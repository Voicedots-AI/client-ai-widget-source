import { useEffect, useRef, useState } from "preact/hooks";
import { X, Send, MessageCircle, Sparkles, GraduationCap, BookOpen, Briefcase, Building2, FileText, FileSpreadsheet, Image, Download, CornerDownRight, UserCheck, Mail } from "lucide-preact";
import { WidgetPortal } from "../components/WidgetPortal";
import RobotMascot from "../components/RobotMascot";

// Text chat with the client's knowledge base. Separate from the voice call:
// no microphone, no agent session. Stays mounted while closed so the
// conversation is still there when the visitor reopens it.

const DEFAULT_CHAT_URL = "https://voice.voicedots.io/chat";
const HISTORY_TURNS = 6;

type Doc = { id: string; title: string; kind: string };
type Message = {
  role: "user" | "assistant"; text: string; at: number; ms?: number; animate?: boolean;
  suggestions?: string[]; documents?: Doc[];
  // Student records stay out of the history that is sent with later questions.
  personal?: boolean; channels?: boolean; menu?: boolean;
};
type Student = { id: string; name: string; roll: string };
type StudentSession = { token: string; students: Student[]; records: { key: string; label: string }[]; expires: number };
// Student login runs as normal chat messages: number, then where to send the code, then the code.
type LoginStep = { at: "phone" } | { at: "channel"; phone: string } | { at: "code"; phone: string; challenge: string };
type Preset = { key: string; label: string; question: string; card?: string };
type LanguageText = {
  hello?: string; meet?: string; help_title?: string; welcome?: string; quick_title?: string; placeholder?: string;
  documents?: string; login?: string; also_ask?: string; cards?: Record<string, string>; labels?: Record<string, string>;
};
type Language = { code: string; label: string; text: LanguageText };
type ChatConfig = {
  institution?: string; languages?: Language[];
  title: string; logo?: string; assistant_name?: string; subtitle?: string; welcome?: string;
  greeting: string; presets: Preset[]; max_chars: number;
  documents?: number; documents_label?: string; documents_question?: string;
  student_login?: string[];
};

const DOC_ICONS: Record<string, any> = { PDF: FileText, Word: FileText, Excel: FileSpreadsheet, CSV: FileSpreadsheet, sheet: FileSpreadsheet, photo: Image };

// The college's own logo, set per college in its chat settings. The robot is
// used only when a college has no logo or its image can't be loaded.
function ChatAvatar({ logo, size, ready }: { logo?: string; size: number; ready: boolean }) {
  const [broken, setBroken] = useState(false);
  if (!ready) return null;
  if (logo && !broken) {
    return <img className="vd-chat-logo" src={logo} alt="" onError={() => setBroken(true)} />;
  }
  return <RobotMascot size={size} />;
}

// ---------- formatting: a tiny, safe subset of markdown (no innerHTML) ----------

// Figures visitors scan for: money, packages, percentages, counts, years.
const FIGURE = /(₹\s?[\d,.]+(?:\s?(?:lakh|crore|LPA|L))?(?:\s?[–-]\s?₹?\s?[\d,.]+(?:\s?(?:lakh|crore|LPA|L))?)?|\b\d[\d,.]*\s?(?:LPA|%|lakh|crore|km|years?|seats|students|programmes|programs|recruiters|companies)\b|\b(?:19|20)\d{2}\b|\bNAAC\s'?A\+'?|\bA\+\+?(?=\W|$))/g;

function inline(text: string, keyBase: string) {
  // **bold** first, then highlight figures inside the plain parts.
  const out: any[] = [];
  text.split(/(\*\*[^*]+\*\*)/g).forEach((part, i) => {
    if (!part) return;
    if (part.startsWith("**") && part.endsWith("**")) {
      out.push(<strong key={`${keyBase}b${i}`} className="vd-md-strong">{part.slice(2, -2)}</strong>);
      return;
    }
    part.split(FIGURE).forEach((bit, j) => {
      if (!bit) return;
      if (j % 2 === 1) out.push(<strong key={`${keyBase}f${i}-${j}`} className="vd-md-figure">{bit}</strong>);
      else out.push(bit.replace(/\*/g, ""));
    });
  });
  return out;
}

function FormattedText({ text }: { text: string }) {
  const blocks: any[] = [];
  let list: { ordered: boolean; items: string[] } | null = null;
  const flush = () => {
    if (!list) return;
    const Tag = list.ordered ? "ol" : "ul";
    const k = blocks.length;
    blocks.push(<Tag key={`l${k}`} className="vd-md-list">{list.items.map((it, i) => <li key={i}>{inline(it, `l${k}-${i}`)}</li>)}</Tag>);
    list = null;
  };
  text.split("\n").forEach((raw) => {
    const line = raw.trim();
    if (!line) { flush(); return; }
    const bullet = line.match(/^[-•*]\s+(.*)$/);
    const numbered = line.match(/^\d+[.)]\s+(.*)$/);
    if (bullet || numbered) {
      const ordered = !!numbered && !bullet;
      if (list && list.ordered !== ordered) flush();
      if (!list) list = { ordered, items: [] };
      list.items.push((bullet || numbered)![1]);
      return;
    }
    flush();
    const k = blocks.length;
    const heading = line.match(/^#{1,4}\s+(.*)$/);
    if (heading) { blocks.push(<div key={`h${k}`} className="vd-md-title">{inline(heading[1].replace(/\*\*/g, ""), `h${k}`)}</div>); return; }
    // "Key Highlights:" or "**Fees**" alone on a line reads as a sub-heading.
    const label = line.match(/^\*\*([^*]+)\*\*:?$/) || (line.length <= 60 && line.endsWith(":") ? [line, line] : null);
    if (label) { blocks.push(<div key={`s${k}`} className="vd-md-sub">{label[1].replace(/\*\*/g, "")}</div>); return; }
    blocks.push(<p key={`p${k}`} className="vd-md-p">{inline(line, `p${k}`)}</p>);
  });
  flush();
  return <div className="vd-md">{blocks}</div>;
}

// Reveal a fresh reply word by word, like it is being typed. Capped at ~1.2s
// so a long answer never keeps the visitor waiting.
function TypedText({ text, onTick, onDone }: { text: string; onTick: () => void; onDone: () => void }) {
  const words = text.split(/(\s+)/);
  const [shown, setShown] = useState(0);
  useEffect(() => {
    const step = Math.max(1, Math.ceil(words.length / 60));
    const t = setInterval(() => {
      setShown((n) => {
        const next = Math.min(words.length, n + step);
        if (next >= words.length) { clearInterval(t); setTimeout(onDone, 0); }
        return next;
      });
      onTick();
    }, 20);
    return () => clearInterval(t);
  }, [text]);
  return (
    <>
      <FormattedText text={words.slice(0, shown).join("")} />
      <span className="vd-chat-cursor" />
    </>
  );
}

function clock(at: number) {
  return new Date(at).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
}

function sessionKey(agentId: string) {
  return `vd-chat-session-${agentId}`;
}

function loadSession(agentId: string): string | null {
  try { return sessionStorage.getItem(sessionKey(agentId)); } catch { return null; }
}

function saveSession(agentId: string, id: string) {
  try { sessionStorage.setItem(sessionKey(agentId), id); } catch { /* private mode */ }
}

const FAILED = "Sorry, I couldn't connect. Please try again.";

async function studentPost(url: string, body: object) {
  let r: Response;
  try {
    r = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  } catch { throw { message: FAILED }; }
  const data = await r.json().catch(() => null);
  if (!r.ok) throw { message: data?.detail?.message || FAILED, reason: data?.detail?.reason };
  return data;
}

const PRESET_ICONS: Record<string, any> = {
  about: Building2, courses: BookOpen, admission: GraduationCap, placement: Briefcase,
};

export default function ChatModal({ isOpen, onClose, agentId, chatUrl }: {
  isOpen: boolean; onClose: () => void; agentId: string; chatUrl?: string;
}) {
  const base = (chatUrl || DEFAULT_CHAT_URL).replace(/\/$/, "");
  const [config, setConfig] = useState<ChatConfig | null>(null);
  const [failed, setFailed] = useState(false);
  const [messages, setMessages] = useState<Message[]>([]);
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [language, setLanguage] = useState("en");
  const [remaining, setRemaining] = useState<number | null>(null);
  // Kept in memory only: a page reload signs the student out.
  const [student, setStudent] = useState<StudentSession | null>(null);
  const [selected, setSelected] = useState<Student | null>(null);
  const [step, setStep] = useState<LoginStep | null>(null);
  const wantedRef = useRef<string>("menu");
  const sessionRef = useRef<string | null>(loadSession(agentId));
  const listRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  // Load name, topics and welcome text the first time the chat opens.
  useEffect(() => {
    if (!isOpen || config) return;
    setFailed(false);
    fetch(`${base}/${encodeURIComponent(agentId)}/config`)
      .then((r) => (r.ok ? r.json() : Promise.reject(r.status)))
      .then((c: ChatConfig) => setConfig(c))
      .catch(() => setFailed(true));
  }, [isOpen, config, base, agentId]);

  // Full-page chat: Escape closes it, and the page behind must not scroll.
  useEffect(() => {
    if (!isOpen) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    window.addEventListener("keydown", onKey);
    const overflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    setTimeout(() => inputRef.current?.focus(), 50);
    return () => {
      window.removeEventListener("keydown", onKey);
      document.body.style.overflow = overflow;
    };
  }, [isOpen]);

  const scrollDown = () => {
    const el = listRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  };
  useEffect(() => {
    listRef.current?.scrollTo({ top: listRef.current.scrollHeight, behavior: "smooth" });
  }, [messages, busy, isOpen]);   // also when a reply finishes typing and its follow-ups appear

  // `shown` is what the visitor sees in their own bubble when it differs.
  const send = async (text: string, preset?: string, shown?: string) => {
    const clean = text.trim();
    if (!clean || busy) return;
    if (step && !preset && await loginInput(clean)) return;
    setStep(null);
    const history = messages.filter((m) => !m.personal).slice(-HISTORY_TURNS).map(({ role, text }) => ({ role, text }));
    setMessages((m) => [...m, { role: "user", text: shown || clean, at: Date.now() }]);
    setInput("");
    setBusy(true);
    const started = performance.now();
    try {
      const r = await fetch(`${base}/${encodeURIComponent(agentId)}/message`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ session_id: sessionRef.current, message: clean, preset, history, language }),
      });
      if (!r.ok) throw new Error(String(r.status));
      const data = await r.json();
      if (data.session_id && data.session_id !== sessionRef.current) {
        sessionRef.current = data.session_id;
        saveSession(agentId, data.session_id);
      }
      if (typeof data.remaining === "number") setRemaining(data.remaining);
      if (data.student) { await openStudent(data.student); return; }
      setMessages((m) => [...m, { role: "assistant", text: data.reply, at: Date.now(),
        ms: Math.round(performance.now() - started), animate: true,
        suggestions: Array.isArray(data.suggestions) ? data.suggestions.slice(0, 3) : [],
        documents: Array.isArray(data.documents) ? data.documents : [] }]);
    } catch {
      setMessages((m) => [...m, { role: "assistant", text: "Sorry, I couldn't connect. Please try again.", at: Date.now() }]);
    } finally {
      setBusy(false);
      setTimeout(() => inputRef.current?.focus(), 0);
    }
  };

  const studentUrl = `${base}/${encodeURIComponent(agentId)}/student`;
  const say = (text: string, extra: Partial<Message> = {}) =>
    setMessages((m) => [...m, { role: "assistant", text, at: Date.now(), personal: true, ...extra }]);
  const askLogin = (text: string) => { setStudent(null); setSelected(null); setStep({ at: "phone" }); say(text); };

  // Text typed while signing in. Returns false when it is an ordinary question.
  const loginInput = async (text: string) => {
    const digits = text.replace(/\D/g, "");
    if (!digits || /[^\d\s+()-]/.test(text)) return false;
    setInput("");
    const mine = (shown: string) => setMessages((m) => [...m, { role: "user", text: shown, at: Date.now(), personal: true }]);
    if (step!.at === "code" && digits.length < 10) {
      mine("•".repeat(digits.length));
      if (digits.length !== 6) { say("The code has 6 digits. Please type it again."); return true; }
      setBusy(true);
      try {
        const d = await studentPost(`${studentUrl}/verify`, { challenge: step!.challenge, code: digits });
        await verified({ token: d.token, students: d.students, records: d.records, expires: Date.now() + d.expires_in * 1000 });
      } catch (e: any) {
        if (e.reason === "expired") setStep({ at: "channel", phone: step!.phone });
        say(e.message, { channels: true });
      } finally { setBusy(false); setTimeout(() => inputRef.current?.focus(), 0); }
      return true;
    }
    mine(text);
    if (digits.length < 10) { say("That number looks too short. Please type your 10 digit mobile number."); return true; }
    setStep({ at: "channel", phone: text });
    say("Where should I send your 6 digit code?", { channels: true });
    return true;
  };
  const sendCode = async (channel: string) => {
    if (busy || !step || step.at === "phone") return;
    const label = channel === "email" ? "Email" : "WhatsApp";
    const phone = step.phone;
    setMessages((m) => [...m, { role: "user", text: `Send on ${label}`, at: Date.now(), personal: true }]);
    setBusy(true);
    try {
      const d = await studentPost(`${studentUrl}/code`, { phone, channel });
      setStep({ at: "code", phone, challenge: d.challenge });
      say(`I've sent a code to **${d.sent_to}** on ${label}. Please type the 6 digit code here. It works for 5 minutes.`, { channels: true });
    } catch (e: any) {
      if (e.reason === "not_registered" || e.reason === "phone") { setStep({ at: "phone" }); say(`${e.message} You can type another number.`); }
      else { setStep({ at: "channel", phone }); say(e.message, { channels: true }); }
    } finally { setBusy(false); setTimeout(() => inputRef.current?.focus(), 0); }
  };

  const showRecord = async (session: StudentSession, who: Student, record: string) => {
    if (record === "menu") { say(`What would you like to see for **${who.name}**?`, { menu: true }); return; }
    try {
      const d = await studentPost(`${studentUrl}/record`, { token: session.token, student_id: who.id, record });
      say(d.reply, { menu: true });
    } catch (e: any) {
      if (e.reason === "login") { wantedRef.current = record; askLogin(e.message); } else say(e.message, { menu: true });
    }
  };
  // "my attendance" typed, or the student card tapped.
  const openStudent = async (record: string) => {
    wantedRef.current = record;
    if (student && selected && Date.now() < student.expires) await showRecord(student, selected, record);
    else askLogin("To show student details, I need to check it's you. Please type the **mobile number** registered with the college.");
  };
  const tapRecord = async (key: string, label: string) => {
    if (busy || !student || !selected) return;
    setMessages((m) => [...m, { role: "user", text: label, at: Date.now(), personal: true }]);
    setBusy(true);
    await showRecord(student, selected, key);
    setBusy(false);
  };
  const verified = async (session: StudentSession) => {
    const who = session.students[0];
    setStudent(session); setSelected(who); setStep(null);
    say(`Verified. Hello! You're viewing **${who.name}** (${who.roll}).`);
    await showRecord(session, who, wantedRef.current);
  };

  if (!isOpen) return null;

  const name = config?.assistant_name || "AI Assistant";
  const languages = config?.languages || [];
  const t: LanguageText = languages.find((l) => l.code === language)?.text || {};
  const maxChars = config?.max_chars || 300;
  const outOfMessages = remaining === 0;
  const typing = busy || messages.some((m) => m.animate);
  const placeholder = !busy && step ? (step.at === "code" ? "Type the 6 digit code..." : "Type your mobile number...")
    : outOfMessages ? "Message limit reached"
    : typing ? `${name} is responding...` : t.placeholder || "Type your question here...";

  const hasDocs = !!config?.documents;
  const docsLabel = t.documents || config?.documents_label || "Brochure & Documents";
  const askDocs = () => send(config?.documents_question || "Show me the brochure and documents", undefined, t.documents);
  const canLogin = !!config?.student_login?.length;
  const lastAssistant = messages.reduce((n, m, i) => (m.role === "assistant" ? i : n), -1);
  const downloadUrl = (id: string) => `${base}/${encodeURIComponent(agentId)}/documents/${encodeURIComponent(id)}`;

  const quickCards = config && config.presets.length > 0 && (
    <div className="vd-chat-cards">
      {config.presets.map((p, i) => {
        const Icon = PRESET_ICONS[p.key] || MessageCircle;
        return (
          <button key={p.key} className="vd-chat-card" style={{ animationDelay: `${0.25 + i * 0.07}s` }}
            disabled={busy || outOfMessages} onClick={() => send(p.question, p.key, t.cards?.[p.key])}>
            <span className="vd-chat-card-icon"><Icon size={16} /></span>
            <span>{t.cards?.[p.key] || p.card || p.question}</span>
          </button>
        );
      })}
      {hasDocs && (
        <button className="vd-chat-card" style={{ animationDelay: `${0.25 + config.presets.length * 0.07}s` }}
          disabled={busy || outOfMessages} onClick={askDocs}>
          <span className="vd-chat-card-icon"><Download size={16} /></span>
          <span>{t.documents || `Download ${docsLabel.toLowerCase()}`}</span>
        </button>
      )}
      {canLogin && (
        <button className="vd-chat-card" style={{ animationDelay: `${0.32 + config.presets.length * 0.07}s` }}
          disabled={busy} onClick={() => openStudent("menu")}>
          <span className="vd-chat-card-icon"><UserCheck size={16} /></span>
          <span>{t.login || "My marks, attendance & fees"}</span>
        </button>
      )}
    </div>
  );

  return (
    <WidgetPortal>
      <div className="vd-chatpage" role="dialog" aria-label={config?.title || "Chat with AI"}>
        {/* ---------- header ---------- */}
        <header className="vd-chatpage-header">
          <div className="vd-chatpage-brand">
            <div className="vd-chatpage-avatar"><ChatAvatar logo={config?.logo} size={40} ready={!!config || failed} /></div>
            <div>
              <h2>{config?.title || "Chat with AI"}</h2>
              {config?.subtitle && <p>{config.subtitle}</p>}
            </div>
          </div>
          <div className="vd-chatpage-actions">
            <span className="vd-chat-online"><i />Online</span>
            <button onClick={onClose} className="vd-chatpage-close" aria-label="Close chat"><X size={20} /></button>
          </div>
        </header>

        {/* ---------- conversation ---------- */}
        <main className="vd-chatpage-body" ref={listRef}>
          <div className="vd-chatpage-inner">
            {failed && <div className="vd-chat-error">Chat is unavailable right now. Please try again later.</div>}
            {!config && !failed && <div className="vd-chat-loading"><div className="vd-chat-typing"><i /><i /><i /></div></div>}

            {config && messages.length === 0 && (
              <section className="vd-chat-welcome">
                <div className="vd-chat-hero">
                  <ChatAvatar logo={config.logo} size={96} ready />
                  <span className="vd-chat-hero-dot" />
                </div>
                {config.institution && <p className="vd-chat-institution">{config.institution}</p>}
                <h1>{(t.meet || "Meet {name}").replace("{name}", name)}</h1>
                <p className="vd-chat-welcome-sub">{t.hello || "Hello! Welcome. How can I help you today?"}</p>
                {languages.length > 1 && (
                  <div className="vd-chat-langs" role="group" aria-label="Choose language">
                    {languages.map((l) => (
                      <button key={l.code} lang={l.code} className={l.code === language ? "on" : ""} aria-pressed={l.code === language}
                        onClick={() => setLanguage(l.code)}>{l.label}</button>
                    ))}
                  </div>
                )}
                {config.welcome && (
                  <div className="vd-chat-help">
                    <h3><Sparkles size={18} /> {t.help_title || "What can I help you with?"}</h3>
                    <p>{t.welcome || config.welcome}</p>
                  </div>
                )}
                <div className="vd-chat-quick-title">{t.quick_title || "Quick Questions"}</div>
                {quickCards}
              </section>
            )}

            {messages.map((m, i) => (
              <div key={i} className={`vd-chat-row ${m.role}`}>
                {m.role === "assistant" && <div className="vd-chat-row-avatar"><ChatAvatar logo={config?.logo} size={34} ready={!!config || failed} /></div>}
                <div className="vd-chat-row-main">
                  <div className={`vd-chat-bubble ${m.role}`}>
                    {m.role === "user" ? m.text : m.animate
                      ? <TypedText text={m.text} onTick={scrollDown}
                          onDone={() => setMessages((all) => all.map((x, j) => (j === i ? { ...x, animate: false } : x)))} />
                      : <FormattedText text={m.text} />}
                  </div>
                  {!m.animate && !!m.documents?.length && (
                    <div className="vd-chat-docs">
                      {m.documents.map((d) => {
                        const Icon = DOC_ICONS[d.kind] || FileText;
                        return (
                          <a key={d.id} className="vd-chat-doc" href={downloadUrl(d.id)} target="_blank" rel="noopener noreferrer" download>
                            <span className="vd-chat-doc-icon"><Icon size={18} /></span>
                            <span className="vd-chat-doc-text"><b>{d.title}</b><small>{d.kind}</small></span>
                            <span className="vd-chat-doc-dl"><Download size={16} /><span>Download</span></span>
                          </a>
                        );
                      })}
                    </div>
                  )}
                  {m.channels && i === lastAssistant && step && step.at !== "phone" && (
                    <div className="vd-student">
                      {step.at === "code" && <div className="vd-chat-suggest-title">Didn't get it? Send again on</div>}
                      <div className="vd-student-row">
                        {config!.student_login!.map((c) => (
                          <button key={c} className="vd-chat-suggest-btn" disabled={busy} onClick={() => sendCode(c)}>
                            {c === "email" ? <Mail size={14} /> : <MessageCircle size={14} />} {c === "email" ? "Email" : "WhatsApp"}
                          </button>
                        ))}
                      </div>
                    </div>
                  )}
                  {m.menu && i === lastAssistant && student && selected && (
                    <div className="vd-student">
                      {student.students.length > 1 && (
                        <div className="vd-student-row">
                          {student.students.map((s) => (
                            <button key={s.id} className={`vd-chat-chip ${s.id === selected.id ? "on" : ""}`} disabled={busy}
                              onClick={() => setSelected(s)}>{s.name}</button>
                          ))}
                        </div>
                      )}
                      <div className="vd-student-grid">
                        {student.records.map((r) => (
                          <button key={r.key} className="vd-chat-suggest-btn" disabled={busy} onClick={() => tapRecord(r.key, r.label)}>{r.label}</button>
                        ))}
                      </div>
                    </div>
                  )}
                  <span className="vd-chat-time">
                    {clock(m.at)}{m.ms !== undefined ? ` · replied in ${(m.ms / 1000).toFixed(1)}s` : ""}
                  </span>
                  {!m.animate && i === lastAssistant && !!m.suggestions?.length && !outOfMessages && (
                    <div className="vd-chat-suggest">
                      <div className="vd-chat-suggest-title">{t.also_ask || "You can also ask"}</div>
                      {m.suggestions.map((q) => (
                        <button key={q} className="vd-chat-suggest-btn" disabled={busy} onClick={() => send(q)}>
                          <CornerDownRight size={14} /> {q}
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            ))}
            {busy && (
              <div className="vd-chat-row assistant">
                <div className="vd-chat-row-avatar thinking"><ChatAvatar logo={config?.logo} size={34} ready={!!config || failed} /></div>
                <div className="vd-chat-typing"><i /><i /><i /></div>
              </div>
            )}
          </div>
        </main>

        {/* ---------- composer ---------- */}
        <footer className="vd-chatpage-footer">
          {messages.length > 0 && config && (
            <div className="vd-chat-chips">
              {config.presets.map((p) => (
                <button key={p.key} className="vd-chat-chip" disabled={busy || outOfMessages}
                  onClick={() => send(p.question, p.key, t.cards?.[p.key])}>{t.labels?.[p.key] || p.label}</button>
              ))}
              {hasDocs && (
                <button className="vd-chat-chip" disabled={busy || outOfMessages} onClick={askDocs}>
                  <Download size={13} /> {docsLabel}
                </button>
              )}
              {canLogin && (
                <button className="vd-chat-chip" disabled={busy} onClick={() => openStudent("menu")}>
                  <UserCheck size={13} /> {t.login || "Student Login"}
                </button>
              )}
            </div>
          )}
          <form className="vd-chat-composer" onSubmit={(e) => { e.preventDefault(); send(input); }}>
            <input
              ref={inputRef}
              type="text"
              value={input}
              maxLength={maxChars}
              disabled={!config || (outOfMessages && !step)}
              inputMode={step ? "tel" : "text"}
              autoComplete={step?.at === "code" ? "one-time-code" : "off"}
              placeholder={placeholder}
              onInput={(e: any) => setInput(e.currentTarget.value)}
            />
            <span className="vd-chat-count">{input.length}/{maxChars}</span>
            <button type="submit" disabled={busy || !input.trim() || !config || (outOfMessages && !step)} aria-label="Send">
              <Send size={18} />
            </button>
          </form>
          <div className="vd-chat-foot">
            {messages.length > 0 && languages.length > 1 && (
              <select className="vd-chat-lang-select" aria-label="Choose language" value={language}
                onChange={(e: any) => setLanguage(e.currentTarget.value)}>
                {languages.map((l) => <option key={l.code} value={l.code}>{l.label}</option>)}
              </select>
            )}
            <span className="vd-chat-powered">Powered by VoiceDots · AI answers may be imperfect</span>
          </div>
        </footer>
      </div>
    </WidgetPortal>
  );
}
