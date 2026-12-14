// Shared only within this page and agent; never store demo credentials.
const studentRecordSessions = new Map<string, number>();
import { useCallback, useEffect, useRef, useState } from "preact/compat";

/**
 * Gemini Live voice controller (multi-tenant).
 *
 * Same returned interface as useVoicedotsConversationController — only the
 * transport differs: a WebSocket to the Gemini Live voice backend
 * (wss://voice.voicedots.io/ws?agent=<agentId>) instead of a LiveKit room.
 * Mic PCM streams up (16k int16), agent PCM streams back (24k int16), and the
 * backend speaks the SAME {type:"TOOL_CALL", function, args} protocol.
 *
 * All audio processing lives in AudioWorklets (audio thread): host pages jank
 * the main thread, and main-thread audio glitches whenever they do. The player
 * keeps a small ring buffer and re-primes after underruns; the mic worklet
 * downsamples to 16k.
 */

const DEFAULT_WS_URL = "wss://voice.voicedots.io/ws";
const MIC_SAMPLE_RATE = 16000;
const AGENT_SAMPLE_RATE = 24000;
const IDLE_TIMEOUT_MS = 30_000;

const WORKLET_SRC = `
class PcmPlayer extends AudioWorkletProcessor {
  constructor() {
    super();
    this.queue = []; this.offset = 0; this.buffered = 0; this.primed = false;
    this.firstPrime = true;   // ~300ms first prime kills start-of-call stutter
    this.sourceRatio = ${AGENT_SAMPLE_RATE} / sampleRate;
    this.port.onmessage = (e) => {
      if (e.data === "clear") { this.queue = []; this.offset = 0; this.buffered = 0; this.primed = false; return; }
      const int16 = new Int16Array(e.data);
      const f = new Float32Array(int16.length);
      for (let i = 0; i < int16.length; i++) f[i] = int16[i] / 32768;
      this.queue.push(f); this.buffered += f.length;
    };
  }
  process(inputs, outputs) {
    const out = outputs[0][0];
    if (!this.primed) {
      const need = this.firstPrime ? 7200 : 2880;       // ~300ms first, ~120ms after
      if (this.buffered - this.offset >= need) { this.primed = true; this.firstPrime = false; }
      else { out.fill(0); return true; }
    }
    let i = 0;
    while (i < out.length && this.queue.length) {
      const cur = this.queue[0];
      const at = Math.floor(this.offset), frac = this.offset - at;
      const a = cur[Math.min(at, cur.length - 1)];
      const b = at + 1 < cur.length ? cur[at + 1] : (this.queue[1]?.[0] ?? a);
      out[i++] = a + (b - a) * frac;
      this.offset += this.sourceRatio;
      while (this.queue.length && this.offset >= this.queue[0].length) {
        this.offset -= this.queue[0].length;
        this.buffered -= this.queue[0].length;
        this.queue.shift();
      }
    }
    if (i < out.length) {
      out.fill(0, i);
      if (!this.queue.length) { this.primed = false; this.port.postMessage("drained"); }
    }
    return true;
  }
}
registerProcessor("pcm-player", PcmPlayer);

class MicCapture extends AudioWorkletProcessor {
  constructor() {
    super();
    this.acc = []; this.accLen = 0;
    this.ratio = sampleRate / ${MIC_SAMPLE_RATE};
    this.speaking = false; this.quietChunks = 0; this.preRoll = [];
  }
  process(inputs) {
    const inp = inputs[0] && inputs[0][0];
    if (!inp) return true;
    this.acc.push(new Float32Array(inp)); this.accLen += inp.length;
    if (this.accLen >= 640 * this.ratio) {
      const all = new Float32Array(this.accLen);
      let o = 0; for (const a of this.acc) { all.set(a, o); o += a.length; }
      this.acc = []; this.accLen = 0;
      const outLen = Math.floor(all.length / this.ratio);
      const out = new Int16Array(outLen);
      for (let i = 0; i < outLen; i++) {
        const from = Math.floor(i * this.ratio);
        const to = Math.min(Math.floor((i + 1) * this.ratio), all.length);
        let s = 0; for (let j = from; j < to; j++) s += all[j];
        const v = Math.max(-1, Math.min(1, s / Math.max(1, to - from)));
        out[i] = v < 0 ? v * 0x8000 : v * 0x7fff;
      }
      let energy = 0;
      for (let i = 0; i < out.length; i++) { const v = out[i] / 32768; energy += v * v; }
      const active = Math.sqrt(energy / Math.max(1, out.length)) >= 0.004;
      if (active) this.port.postMessage("user_voice_activity");
      if (!this.speaking) {
        this.preRoll.push(out);
        if (this.preRoll.length > 5) this.preRoll.shift();
        if (active) {
          this.speaking = true; this.quietChunks = 0;
          for (const chunk of this.preRoll) {
            const data = chunk.buffer;
            this.port.postMessage(data, [data]);
          }
          this.preRoll = [];
        }
      } else {
        const data = out.buffer;
        this.port.postMessage(data, [data]);
        this.quietChunks = active ? 0 : this.quietChunks + 1;
        if (this.quietChunks >= 20) {
          this.speaking = false; this.quietChunks = 0;
          this.port.postMessage("audio_stream_end");
        }
      }
    }
    return true;
  }
}
registerProcessor("mic-capture", MicCapture);
`;
const workletUrl = () => URL.createObjectURL(new Blob([WORKLET_SRC], { type: "application/javascript" }));

type Avatar = { name: string; role?: string; image?: string };

import { accessUrl, DEFAULT_VOICE_ACCESS, parseVoiceAccess } from "./voiceAccess";

export function useGeminiConversationController(wsBaseUrl?: string) {
    const [access, setAccess] = useState(DEFAULT_VOICE_ACCESS);
    const accessRef = useRef(DEFAULT_VOICE_ACCESS);
    const endpoint = accessUrl(wsBaseUrl || DEFAULT_WS_URL);
    const storageKey = "vd-voice-retry:" + endpoint;
    const updateAccess = (data: any) => {
        const next = { ...accessRef.current, ...parseVoiceAccess(data) };
        accessRef.current = next; setAccess(next);
        try { localStorage.setItem(storageKey, String(next.retryAt)); } catch { /* storage optional */ }
    };
    const refreshAccess = useCallback(async () => {
        try {
            const response = await fetch(endpoint, { cache: "no-store" });
            if (response.ok) updateAccess(await response.json());
        } catch { /* Backend remains authoritative on connect. */ }
    }, [endpoint]);
    useEffect(() => {
        try {
            const retryAt = Number(localStorage.getItem(storageKey));
            if (Number.isFinite(retryAt) && retryAt > Date.now()) {
                accessRef.current = { ...accessRef.current, retryAt };
                setAccess(accessRef.current);
            }
        } catch { /* storage optional */ }
        void refreshAccess();
        const refresh = () => { if (!document.hidden) void refreshAccess(); };
        const timer = window.setInterval(refresh, 15000);
        window.addEventListener("focus", refresh);
        return () => { clearInterval(timer); window.removeEventListener("focus", refresh); };
    }, [refreshAccess]);
    const [micMuted, setMicMuted] = useState(false);
    const [video, setVideo] = useState<{ url: string; title: string; kind?: "page" } | null>(null);
    const videoOpen = useRef(false);
    // While the visitor has the video unmuted, its sound must not reach the agent.
    const videoAudible = useRef(false);
    videoOpen.current = video !== null;
    if (!video) videoAudible.current = false;
    // Tell the server too, so its silence timer waits while the video plays.
    useEffect(() => {
        const ws = wsRef.current;
        if (ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: "VIDEO_STATE", open: video !== null }));
    }, [video]);
    const [isConnected, setIsConnected] = useState(false);
    const [isConnecting, setIsConnecting] = useState(false);
    const [isSpeaking, setIsSpeaking] = useState(false);

    const startingRef = useRef(false);
    const connectionGeneration = useRef(0);
    const idleTimer = useRef<number | undefined>(undefined);
    const lastUserVoiceAt = useRef(0);
    const [activeAvatar, setActiveAvatar] = useState<string | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [errorCode, setErrorCode] = useState<string | null>(null);
    const [loginOpen, setLoginOpen] = useState(false);
    const [staffAttendanceOpen, setStaffAttendanceOpen] = useState(false);
    const [staffAttendanceRevision, setStaffAttendanceRevision] = useState(0);
    const [studentFlow, setStudentFlow] = useState<any>({ open: false, intent: "fee", period: "today", semester: null });

    // DATA COLLECTION STATE (same semantics as the LiveKit controller)
    const [dataCollectionOpen, setDataCollectionOpen] = useState(false);
    const [userData, setUserData] = useState<any>(null);
    const [dataConfirmed, setDataConfirmed] = useState(false);
    const [leadFormEditable, setLeadFormEditable] = useState(false);

    const avatarsRef = useRef<Avatar[]>([]);
    const agentIdRef = useRef<string>("");

    // transport refs
    const wsRef = useRef<WebSocket | null>(null);
    const micCtxRef = useRef<AudioContext | null>(null);
    const playCtxRef = useRef<AudioContext | null>(null);
    const streamRef = useRef<MediaStream | null>(null);
    const playerNodeRef = useRef<AudioWorkletNode | null>(null);
    const micNodeRef = useRef<AudioWorkletNode | null>(null);
    const playDestRef = useRef<MediaStreamAudioDestinationNode | null>(null);
    const audioElRef = useRef<HTMLAudioElement | null>(null);
    const micMutedRef = useRef(false);

    const sendJSON = (obj: Record<string, unknown>) => {
        const ws = wsRef.current;
        if (ws && ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(obj));
    };

    // Session-level lead guard (mirrors the LiveKit controller): once captured
    // or dismissed, the popup must not re-appear this session.
    const leadCapturedRef = useRef(false);
    const isLeadAlreadyCaptured = () => {
        return leadCapturedRef.current;
    };
    const markLeadCaptured = () => {
        leadCapturedRef.current = true;
    };

    const handleUserDataCollected = async (data: any) => {
        setUserData(data);
        setDataCollectionOpen(false);
        markLeadCaptured();
        sendJSON({ type: "USER_DATA", data });
        sendJSON({ type: "POPUP_STATE", open: false });
    };

    const handleLeadFormClose = async () => {
        setDataCollectionOpen(false);
        // Dismissal suppresses repeats for this call only. Do not persist it
        // across future visits and do not manufacture an empty USER_DATA event.
        leadCapturedRef.current = true;
        sendJSON({ type: "POPUP_STATE", open: false });
        sendJSON({ type: "LEAD_DECLINED" });
    };

    const toggleMic = async () => {
        const next = !micMutedRef.current;
        micMutedRef.current = next;
        setMicMuted(next);
        streamRef.current?.getAudioTracks().forEach((t) => (t.enabled = !next));
        if (next) sendJSON({ type: "AUDIO_STREAM_END" });
    };

    const playAudioChunk = (buf: ArrayBuffer) => {
        const ctx = playCtxRef.current;
        if (ctx?.state === "suspended") ctx.resume().catch(() => {});
        playerNodeRef.current?.port.postMessage(buf, [buf]);
    };

    // Barge-in / stop: flush the player worklet's queue.
    const stopPlayback = () => {
        playerNodeRef.current?.port.postMessage("clear");
    };

    const cleanup = useCallback(() => {
        connectionGeneration.current += 1;
        window.clearInterval(idleTimer.current);
        studentRecordSessions.delete(agentIdRef.current);
        setStudentFlow({ open: false, intent: "fee", period: "today", semester: null });
        const ws = wsRef.current;
        wsRef.current = null;
        if (ws) {
            ws.onopen = ws.onmessage = ws.onclose = ws.onerror = null;
            try {
                if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: "stop" }));
            } catch {
                // The peer can disconnect between checking readyState and sending.
            } finally {
                ws.close();
            }
        }
        playerNodeRef.current?.port.postMessage("clear");
        streamRef.current?.getTracks().forEach((t) => t.stop()); streamRef.current = null;
        micCtxRef.current?.close().catch(() => {}); micCtxRef.current = null;
        playCtxRef.current?.close().catch(() => {}); playCtxRef.current = null;
        audioElRef.current?.pause(); audioElRef.current = null;
        playDestRef.current = null;
        playerNodeRef.current = null; micNodeRef.current = null;
        startingRef.current = false;
        micMutedRef.current = false;
        setMicMuted(false);
        setIsConnected(false); setIsSpeaking(false); setIsConnecting(false);
        setActiveAvatar(null);
    }, []);

    useEffect(() => {
        window.addEventListener("pagehide", cleanup);
        return () => {
            window.removeEventListener("pagehide", cleanup);
            cleanup();
        };
    }, [cleanup, wsBaseUrl]);

    // Section navigation on the HOST site: /section path (SPA-unaware but works
    // for the common static/MPA case); "home" scrolls to top of /.
    const navigation = (id: string) => {
        if (!id) return;
        if (typeof (window as any).VoiceDotsNavigate === "function") {
            (window as any).VoiceDotsNavigate(id);
            return;
        }
        const local = document.getElementById(id);
        if (local) {
            local.scrollIntoView({ behavior: "smooth" });
            return;
        }
        if (id.toLowerCase() === "home") {
            if (window.location.pathname !== "/") window.location.href = "/";
            else window.scrollTo({ top: 0, behavior: "smooth" });
        } else {
            window.location.href = `/${id}`;
        }
    };

    const handleToolCall = async (msg: any) => {
        if (msg.function === "showVideo" || msg.function === "showMedia") {
            // showMedia is a photo, PDF or sheet: a server-built page shown in a sandboxed frame.
            const url = String(msg.args?.url ?? "");
            if (/^https:\/\//i.test(url)) setVideo({ url, title: String(msg.args?.title ?? "College media"),
                kind: msg.function === "showMedia" ? "page" : undefined });
        } else if (msg.function === "openValidationPopup") {
            if (isLeadAlreadyCaptured()) {
                sendJSON({ type: "POPUP_STATE", open: false });
                return;
            }
            const lead = {
                name: msg.args?.name ?? "", email: msg.args?.email ?? "", phone: msg.args?.phone ?? "",
            };
            setDataConfirmed(false);
            setUserData(lead);
            setLeadFormEditable(!(lead.name && lead.email && lead.phone));
            setDataCollectionOpen(true);
            sendJSON({ type: "POPUP_STATE", open: true });
        } else if (msg.function === "updateField") {
            const f = msg.args?.field, v = msg.args?.value;
            if (f && v !== undefined) setUserData((prev: any) => ({ ...prev, [f]: v }));
        } else if (msg.function === "confirmSave") {
            const generation = connectionGeneration.current;
            setDataConfirmed(true);
            markLeadCaptured();
            setUserData((prev: any) => { if (prev) sendJSON({ type: "USER_DATA", data: prev }); return prev; });
            setTimeout(() => {
                if (generation !== connectionGeneration.current) return;
                setDataCollectionOpen(false);
                setDataConfirmed(false);
                sendJSON({ type: "POPUP_STATE", open: false });
            }, 2000);
        } else if (msg.function === "navigateToSection") {
            const section = msg.args?.section_name || msg.args?.section || msg.args?.id || "";
            if (section) navigation(String(section));
        } else if (msg.function === "externalPageNavigation") {
            if (msg.args?.id) window.location.href = msg.args.id;
        } else if (msg.function === "glowAvatar" && msg.args?.name) {
            // Persona keys don't always match widget avatar names — resolve
            // against this widget's configured avatars.
            const raw = String(msg.args.name);
            const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "");
            const hit = avatarsRef.current.find((a) =>
                norm(a.name) === norm(raw) || norm(a.name) === norm(raw.replace(/_/g, " ")));
            setActiveAvatar(hit ? hit.name.toLocaleLowerCase().replace(" ", "_") : raw);
        } else if (msg.function === "endCall") {
            // Let the queued goodbye finish before tearing down: the player
            // worklet posts "drained" when its buffer empties.
            const node = playerNodeRef.current;
            const generation = connectionGeneration.current;
            if (node) {
                let done = false;
                const finish = () => {
                    if (done || generation !== connectionGeneration.current) return;
                    done = true;
                    cleanup();
                };
                node.port.addEventListener("message", (e: MessageEvent) => {
                    if (e.data === "drained") setTimeout(finish, 300);
                });
                node.port.start();
                setTimeout(finish, 10000);   // failsafe
            } else {
                cleanup();
            }
        } else if (msg.function === "appointmentBooked") {
            console.info("[VoiceWidget] Tool completed", { tool: "appointmentBooked" });
        } else if (msg.function === "staffAttendanceMarked") {
            setStaffAttendanceRevision(n => n + 1);
        } else if (msg.function === "requestStaffAttendance") {
            setStaffAttendanceOpen(true);
        } else if (msg.function === "requestLogin") {
            const intent = ["marks", "attendance", "academic_review", "academic_contacts"].includes(msg.args?.intent)
                ? msg.args.intent : "fee";
            const period = ["today", "week", "month", "semester"].includes(msg.args?.period)
                ? msg.args.period : "today";
            const rawSemester = msg.args?.semester;
            const semester = rawSemester == null ? null
                : typeof rawSemester === "number" && Number.isInteger(rawSemester) ? rawSemester
                : typeof rawSemester === "string" && /^\s*\d+\s*$/.test(rawSemester) ? Number(rawSemester) : 0;
            setStudentFlow({ open: true, intent, period, semester });
            if ((studentRecordSessions.get(agentIdRef.current) || 0) > Date.now()) {
                sendJSON({ type: "LOGIN_RESULT", status: "success", intent });
            }
            sendJSON({ type: "POPUP_STATE", open: true });
        }
    };

    const start = useCallback(async (agentId: string, avatars: Avatar[] = []) => {
        if (startingRef.current) return;
        if (isConnected || isConnecting) return;
        startingRef.current = true;
        agentIdRef.current = agentId;
        avatarsRef.current = avatars;
        leadCapturedRef.current = false;
        setIsConnecting(true);
        setError(null);
        setErrorCode(null);
        if (accessRef.current.retryAt > Date.now()) {
            setErrorCode("IP_RATE_LIMIT");
            setError("The connection limit has been reached. Please wait for the retry countdown.");
            setIsConnecting(false); startingRef.current = false;
            return;
        }

        accessRef.current = { ...accessRef.current, sessionDeadline: undefined };
        setAccess(accessRef.current);
        const generation = ++connectionGeneration.current;
        let url: string | undefined;
        try {
            // Audio contexts MUST be created (and resumed) inside the click
            // gesture — creating them later in ws.onopen leaves them suspended
            // under the browser autoplay policy and the agent plays silently.
            // Use the device-native context rate. PcmPlayer explicitly resamples
            // the 24 kHz agent stream; forcing 24 kHz is ignored by some browsers
            // and caused the opening audio to play fast/high-pitched.
            const playCtx = new AudioContext();
            playCtxRef.current = playCtx;
            await playCtx.resume().catch(() => {});
            if (generation !== connectionGeneration.current) return;
            url = workletUrl();
            await playCtx.audioWorklet.addModule(url);
            if (generation !== connectionGeneration.current) return;
            const playerNode = new AudioWorkletNode(playCtx, "pcm-player");
            playerNodeRef.current = playerNode;

            // Route agent audio via an <audio> element so the browser's echo
            // canceller subtracts it from the mic.
            const playDest = playCtx.createMediaStreamDestination();
            playDestRef.current = playDest;
            playerNode.connect(playDest);
            const audioEl = new Audio();
            audioEl.srcObject = playDest.stream;
            audioEl.play().catch((e) => console.warn("audio playback blocked:", e));
            audioElRef.current = audioEl;

            const stream = await navigator.mediaDevices.getUserMedia({
                audio: { echoCancellation: true, noiseSuppression: true },
            });
            if (generation !== connectionGeneration.current) {
                stream.getTracks().forEach((track) => track.stop());
                return;
            }
            streamRef.current = stream;

            // Mic context at the browser's native rate; the worklet downsamples.
            const micCtx = new AudioContext();
            micCtxRef.current = micCtx;
            await micCtx.resume().catch(() => {});
            if (generation !== connectionGeneration.current) return;
            await micCtx.audioWorklet.addModule(url);
            if (generation !== connectionGeneration.current) return;

            const base = wsBaseUrl || DEFAULT_WS_URL;
            const ws = new WebSocket(`${base}${base.includes("?") ? "&" : "?"}agent=${encodeURIComponent(agentId)}`);
            ws.binaryType = "arraybuffer";
            wsRef.current = ws;
            lastUserVoiceAt.current = performance.now();
            idleTimer.current = window.setInterval(() => {
                // Watching a video is not silence: the 30 s count restarts when it closes.
                if (videoOpen.current) lastUserVoiceAt.current = performance.now();
                if (wsRef.current !== ws || performance.now() - lastUserVoiceAt.current < IDLE_TIMEOUT_MS) return;
                const connected = ws.readyState === WebSocket.OPEN;
                setErrorCode(connected ? "IDLE_TIMEOUT" : "CONNECTION_FAILED");
                setError(connected
                    ? "The call ended after 30 seconds without speech."
                    : "The voice service took too long to connect. Please try again.");
                console.info("[VoiceWidget] Session closed", { reason: connected ? "idle_timeout" : "connect_timeout" });
                cleanup();
                void refreshAccess();
            }, 1000);

            ws.onopen = () => {
                lastUserVoiceAt.current = performance.now();
                ws.send(JSON.stringify({ type: "CAPS", media: true }));
                const source = micCtx.createMediaStreamSource(stream);
                const micNode = new AudioWorkletNode(micCtx, "mic-capture");
                micNodeRef.current = micNode;
                micNode.port.onmessage = (e) => {
                    if (ws.readyState !== WebSocket.OPEN) return;
                    if (e.data === "user_voice_activity") {
                        if (!micMutedRef.current) lastUserVoiceAt.current = performance.now();
                        return;
                    }
                    if (e.data === "audio_stream_end") {
                        ws.send(JSON.stringify({ type: "AUDIO_STREAM_END" }));
                        return;
                    }
                    if (micMutedRef.current || videoAudible.current) return;
                    ws.send(e.data);
                };
                source.connect(micNode);
                micNode.connect(micCtx.destination);   // keeps the node running (outputs silence)

                setIsConnected(true);
                setIsConnecting(false);
                startingRef.current = false;
            };

            ws.onmessage = async (event) => {
                if (event.data instanceof ArrayBuffer) {
                    if (!videoAudible.current) playAudioChunk(event.data);
                    return;
                }
                try {
                    const msg = JSON.parse(event.data);
                    if (msg.type === "SessionLimits") {
                        updateAccess(msg);
                    } else if (msg.type === "TOOL_CALL") {
                        await handleToolCall(msg);
                    } else if (msg.type === "UserStartedSpeaking" ||
                               msg.type === "FlushAgentAudio" ||
                               msg.type === "PersonaSwitchStarted") {
                        stopPlayback();   // barge-in: silence queued agent audio
                        setIsSpeaking(false);
                    } else if (msg.type === "Latency") {
                        setIsSpeaking(true);
                    } else if (msg.type === "AgentAudioDone") {
                        setIsSpeaking(false);
                    } else if (msg.type === "Error") {
                        console.error("[VoiceWidget] Agent error", { code: msg.code || "AGENT_ERROR" });
                        setErrorCode(msg.code || "AGENT_ERROR");
                        if (msg.code === "IP_RATE_LIMIT") updateAccess({ ...msg, remaining: 0 });
                        setError(msg.description || "Agent error");
                    } else if (msg.type === "LeadValidationError") {
                        setError(msg.description || "Please check your contact details");
                        setDataCollectionOpen(true);
                    }
                } catch {
                    console.error("[VoiceWidget] Agent message could not be handled");
                }
            };

            ws.onclose = (event) => {
                console.info("[VoiceWidget] Connection closed", { code: event.code, clean: event.wasClean });
                cleanup();
                void refreshAccess();
            };
            ws.onerror = () => {
                setErrorCode("CONNECTION_FAILED");
                setError("Connection failed");
                cleanup();
                void refreshAccess();
            };
        } catch (err: any) {
            if (generation !== connectionGeneration.current) return;
            console.error("[VoiceWidget] Connection setup failed", { type: err?.name });
            setError(err?.message || "Failed to start conversation");
            cleanup();
        } finally {
            if (url) URL.revokeObjectURL(url);
        }
    }, [isConnected, isConnecting, wsBaseUrl, cleanup, refreshAccess]);

    const stop = async () => {
        cleanup();
    };

    return {
        access,
        refreshAccess,
        start,
        stop,
        isConnected,
        isConnecting,
        isSpeaking,
        activeAvatar,
        setActiveAvatar,
        toggleMic,
        micMuted,
        video,
        closeVideo: () => setVideo(null),
        setVideoSound: (audible: boolean) => {
            if (audible === videoAudible.current) return;
            videoAudible.current = audible;
            if (!audible) return;
            stopPlayback();   // do not let the agent talk over the video
            const ws = wsRef.current;
            if (ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: "AUDIO_STREAM_END" }));
        },
        error,
        errorCode,
        setError,
        loginOpen,
        setLoginOpen,
        dataCollectionOpen,
        setDataCollectionOpen,
        handleUserDataCollected,
        handleLeadFormClose,
        leadFormEditable,
        userData,
        setUserData,
        dataConfirmed,
        staffAttendanceOpen,
        staffAttendanceRevision,
        staffVerified: (token: string) => sendJSON({ type: "STAFF_SESSION", token }),
        staffClosed: () => sendJSON({ type: "STAFF_SESSION", token: "" }),
        closeStaffAttendance: () => setStaffAttendanceOpen(false),
        studentAuthenticated: (studentRecordSessions.get(agentIdRef.current) || 0) > Date.now(),
        studentFlow,
        closeStudentFlow: () => {
            setStudentFlow((prev: any) => ({ ...prev, open: false }));
            sendJSON({ type: "POPUP_STATE", open: false });
            if ((studentRecordSessions.get(agentIdRef.current) || 0) <= Date.now()) {
                sendJSON({ type: "LOGIN_RESULT", status: "cancelled", intent: studentFlow.intent });
            }
        },
        studentLoginSuccess: (token: string, expiresIn = 1800) => {
            studentRecordSessions.set(agentIdRef.current, Date.now() + Math.min(1800, Number(expiresIn) || 1800) * 1000);
            setStudentFlow((flow: any) => ({ ...flow }));
            sendJSON({ type: "STUDENT_SESSION", token });
            sendJSON({ type: "LOGIN_RESULT", status: "success", intent: studentFlow.intent });
        },
        studentResult: (status: string, identifier: string) => sendJSON({
            type: "FEE_RESULT", status, intent: studentFlow.intent, rollNo: identifier,
        }),
    };
}
