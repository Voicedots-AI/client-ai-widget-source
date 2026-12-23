import VideoModal from "../modals/VideoModal";
import { Mic, MicOff, Square, LucideMinimize2, MessageCircle } from "lucide-preact";
import { useRef, useEffect, useState } from "preact/hooks";
import AnimationController from "../features/AnimationController";
import type { AvatarHandle } from "../features/AnimationController";
import { useVoicedotsConversationController } from "../features/voicedotsConversationController";
import { useGeminiConversationController } from "../features/geminiConversationController";
import DataCollectionModal from "../modals/DataCollectionModal";
import VoicedotsDataCollectionModal from "../modals/VoicedotsDataCollectionModal";
import StaffAttendanceModal from "../modals/StaffAttendanceModal";
import StudentRecordModal from "../modals/StudentRecordModal";
import ChatModal from "../modals/ChatModal";
import type { Avatar } from "../features/types";
import { DEFAULT_VOICE_ACCESS, formatClock } from "../features/voiceAccess";


export default function AITeamWidget({ title, brandName, agentId, studentClient, attendanceWorkspace, openStaffOnLoad = false, avatars, logo, pos, mini, autoCloseSeconds = 0, msg, pipeline, wsUrl, chat = false, chatUrl }: { title: string, brandName?: string, agentId: string, studentClient?: "cmrtc" | "demo", attendanceWorkspace?: string, openStaffOnLoad?: boolean, avatars: Avatar[], logo: string, pos: string, mini: boolean, autoCloseSeconds?: number, msg: string, pipeline?: string, wsUrl?: string, chat?: boolean, chatUrl?: string }) {
  // The collapsed pill shows the client's own name; falls back to ours.
  const pillName = brandName || "VoiceDots";
  const [minimized, setMinimized] = useState(mini);
  // The auto-close is a greeting, not a rule: it fires once, for the card the
  // visitor did not open themselves. Any sign they want the card — opening it,
  // closing it, starting a call — spends it for the rest of the page view.
  const autoCloseSpent = useRef(!autoCloseSeconds || mini);
  const closeWidget = () => { autoCloseSpent.current = true; setMinimized(true); };
  const openWidget = () => { autoCloseSpent.current = true; setMinimized(false); };
  let tag = "default";
  let conversation;
  // "websocket" and "sarvam" are legacy aliases kept so older embeds keep working;
  // all of them run the Gemini Live pipeline.
  if (pipeline === "gemini" || pipeline === "websocket" || pipeline === "sarvam") {
    conversation = useGeminiConversationController(wsUrl);
    tag = "voicedots";
  } else {
    // LiveKit path, for clients not yet on the WebSocket pipeline.
    conversation = useVoicedotsConversationController();
    tag = "voicedots";
  }
  const studentConversation = conversation as any;
  useEffect(() => {
    if (conversation.error) {
      console.error("[VoiceWidget] Voice request failed", {
        code: studentConversation.errorCode || "VOICE_ERROR",
        message: conversation.error,
      });
    }
  }, [conversation.error, studentConversation.errorCode]);
  const [staffOpen, setStaffOpen] = useState(false);
  // Text chat: its own popup, unrelated to the voice call.
  const [chatOpen, setChatOpen] = useState(false);
  const openChat = () => { autoCloseSpent.current = true; setChatOpen(true); };
  const [staffVoice, setStaffVoice] = useState(false);
  const openStaff = () => { autoCloseSpent.current = true; setStaffVoice(false); conversation.stop(); setStaffOpen(true); };
  const openedStaffOnLoad = useRef(false);
  useEffect(() => {
    if (openStaffOnLoad && attendanceWorkspace && !openedStaffOnLoad.current) {
      openedStaffOnLoad.current = true;
      openStaff();
    }
  }, [openStaffOnLoad, attendanceWorkspace]);
  useEffect(() => {
    if (attendanceWorkspace && studentConversation.staffAttendanceOpen) {
      autoCloseSpent.current = true; setStaffVoice(true); setStaffOpen(true); studentConversation.closeStaffAttendance();
    }
  }, [attendanceWorkspace, studentConversation.staffAttendanceOpen]);

  const avatarRefs = useRef<Record<string, AvatarHandle | null>>({});
  const isWebVoice = pipeline === "gemini" || pipeline === "websocket" || pipeline === "sarvam";
  const access = studentConversation.access || DEFAULT_VOICE_ACCESS;
  const [now, setNow] = useState(Date.now());
  const [timeLeft, setTimeLeft] = useState(isWebVoice ? DEFAULT_VOICE_ACCESS.sessionSeconds : 360);
  const [fallbackDeadline, setFallbackDeadline] = useState(0);
  const retrySeconds = Math.max(0, Math.ceil((access.retryAt - now) / 1000));
  useEffect(() => {
    if (!isWebVoice) return;
    const timer = window.setInterval(() => setNow(Date.now()), 250);
    return () => clearInterval(timer);
  }, [isWebVoice]);

  // Start/Stop Logic
  const startConversation = () => {
    if (avatars.length > 0) {
      const firstAgent = avatars[0];
      conversation.setActiveAvatar(firstAgent.name.toLocaleLowerCase().replace(" ", "_"));
      conversation.start(agentId, avatars);
    }
  };

  // Sync Animations with Conversation State
  useEffect(() => {
    const activeName = conversation.activeAvatar;
    if (!activeName) return;

    if (conversation.isSpeaking) {
      avatarRefs.current[activeName]?.startTalking();
    } else {
      avatarRefs.current[activeName]?.stopTalking();
    }
  }, [conversation.isSpeaking, conversation.activeAvatar]);

  // Auto-close: fold the opening card away after the configured seconds unless
  // the visitor has engaged with it by then.
  useEffect(() => {
    if (autoCloseSpent.current || minimized) return;
    if (conversation.isConnected || conversation.isConnecting) {
      autoCloseSpent.current = true;
      return;
    }
    const timer = setTimeout(() => {
      autoCloseSpent.current = true;
      setMinimized(true);
    }, autoCloseSeconds * 1000);

    return () => clearTimeout(timer);
  }, [autoCloseSeconds, minimized, conversation.isConnected, conversation.isConnecting]);

  // Use elapsed wall time so background tabs do not extend the countdown.
  useEffect(() => {
    if (conversation.isConnected) setFallbackDeadline(Date.now() + (isWebVoice ? DEFAULT_VOICE_ACCESS.sessionSeconds : 360) * 1000);
    else setFallbackDeadline(0);
  }, [conversation.isConnected, isWebVoice]);
  useEffect(() => {
    if (!conversation.isConnected || !fallbackDeadline) return;
    const deadline = isWebVoice && access.sessionDeadline ? access.sessionDeadline : fallbackDeadline;
    const update = () => setTimeLeft(Math.max(0, Math.ceil((deadline - Date.now()) / 1000)));
    update();
    const timer = window.setInterval(update, 250);
    return () => clearInterval(timer);
  }, [conversation.isConnected, fallbackDeadline, access.sessionDeadline, isWebVoice]);

  useEffect(() => {
    const deadline = isWebVoice && access.sessionDeadline ? access.sessionDeadline : fallbackDeadline;
    if (conversation.isConnected && deadline > 0 && deadline <= Date.now()) conversation.stop();
  }, [timeLeft, conversation.isConnected, fallbackDeadline, access.sessionDeadline, isWebVoice]);
  useEffect(() => {
    if (isWebVoice && access.retryAt > 0 && retrySeconds === 0) void studentConversation.refreshAccess?.();
  }, [retrySeconds]);

  const quotaExhausted = isWebVoice && retrySeconds > 0;

  return (
    <div className={`vd-widget-container vd-pos-${pos}`}>
      {/* ================= MODALS ================= */}
      {tag === "voicedots" && !conversation.leadFormEditable && (
        <VoicedotsDataCollectionModal
          isOpen={conversation.dataCollectionOpen}
          title="Verify Information"
          onClose={conversation.handleLeadFormClose}
          data={conversation.userData}
          confirmed={conversation.dataConfirmed}
        />
      )}

      {/* Lead-gen flow: agent opened the popup with missing fields — the user
          types their details and submits (avoids STT errors on emails/numbers). */}
      {tag === "voicedots" && conversation.leadFormEditable && (
        <DataCollectionModal
          isOpen={conversation.dataCollectionOpen}
          title="Your Details"
          onClose={conversation.handleLeadFormClose}
          data={conversation.userData}
          onSubmit={conversation.handleUserDataCollected}
        />
      )}

      {tag !== "voicedots" && (
        <DataCollectionModal
          isOpen={conversation.dataCollectionOpen}
          title="Verify Information"
          onClose={() => conversation.setDataCollectionOpen(false)}
          data={conversation.userData}
          onSubmit={conversation.handleUserDataCollected}
        />
      )}

      {tag === "voicedots" && studentConversation.studentFlow && (
        <StudentRecordModal
          flow={studentConversation.studentFlow}
          authenticated={studentConversation.studentAuthenticated === true}
          client={studentClient === "cmrtc" || agentId === "voicedots_agent_cmrtc_fbe08f2d9d25" ? "cmrtc" : "demo"}
          onClose={studentConversation.closeStudentFlow}
          onLogin={studentConversation.studentLoginSuccess}
          onResult={studentConversation.studentResult}
        />
      )}

      {staffOpen && attendanceWorkspace && <StaffAttendanceModal workspace={attendanceWorkspace} voiceMode={staffVoice} voiceConnected={conversation.isConnected} onVerified={studentConversation.staffVerified} attendanceRevision={studentConversation.staffAttendanceRevision} onClose={() => { setStaffOpen(false); if (staffVoice) studentConversation.staffClosed?.(); }} />}
      {chat && <ChatModal isOpen={chatOpen} onClose={() => setChatOpen(false)} agentId={agentId} chatUrl={chatUrl} />}
      <VideoModal teamName={title} logo={logo} video={(conversation as any).video ?? null} onSound={(on) => (conversation as any).setVideoSound?.(on)} onClose={() => (conversation as any).closeVideo?.()} />

      {/* ================= MAIN WIDGET ================= */}
      {!minimized && (
        <div className="vd-main-card">
          <div className="vd-header">
            <div className="vd-title-group">
              <h3>{title}</h3>
              {conversation.isConnected && (
                <span className="vd-timer">{formatClock(timeLeft)}</span>
              )}
            </div>
            <button onClick={closeWidget} className="vd-icon-btn">
              <LucideMinimize2 size={18} />
            </button>
          </div>

          <div className="vd-body">
            {attendanceWorkspace && <button className="vd-btn-primary" style={{ marginBottom: "12px", width: "100%" }} onClick={openStaff}>Staff attendance</button>}
            <div className={`vd-avatar-grid count-${avatars.length}`}>
              {avatars.map((avatar) => (
                <div 
                  key={avatar.name} 
                  className={`vd-avatar-item ${conversation.activeAvatar === avatar.name.toLowerCase().replace(" ", "_") ? 'active' : ''}`}
                  onMouseEnter={() => {
                     if (!conversation.isSpeaking || conversation.activeAvatar !== avatar.name.toLowerCase().replace(" ", "_")) {
                       avatarRefs.current[avatar.name.toLowerCase().replace(" ", "_")]?.triggerHover();
                     }
                  }}
                  onMouseLeave={() => {
                     if (!conversation.isSpeaking || conversation.activeAvatar !== avatar.name.toLowerCase().replace(" ", "_")) {
                       avatarRefs.current[avatar.name.toLowerCase().replace(" ", "_")]?.stopHover();
                     }
                  }}
                >
                   <AnimationController
                      lottieSrc={avatar.avatar}
                      ref={(el: AvatarHandle | null) => { avatarRefs.current[avatar.name.toLowerCase().replace(" ", "_")] = el; }}
                    />
                  <p>{avatar.role}</p>
                </div>
              ))}
            </div>


            <div className="vd-controls">
              {!conversation.isConnected ? (
                <>
                  <button className="vd-btn-primary" onClick={startConversation} disabled={conversation.isConnecting || quotaExhausted} title={quotaExhausted ? `Available again in ${formatClock(retrySeconds)}` : undefined}>
                    {conversation.isConnecting ? (
                      <>
                        <div className="vd-btn-icon-wrapper vd-sliding">
                          <img src={logo} alt="VoiceDots Logo" />
                        </div>
                        Connecting...
                      </>
                    ) : (
                      <>
                        <div className="vd-btn-icon-wrapper">
                          <img src={logo} alt="VoiceDots Logo" />
                        </div>
                        Let's Talk
                      </>
                    )}
                  </button>
                  {chat && (
                    <button className="vd-btn-primary vd-chat-btn" onClick={openChat} aria-label="Let's Chat">
                      <div className="vd-btn-icon-wrapper">
                        <MessageCircle size={18} color="var(--theme-color, #8B5CF6)" />
                      </div>
                      Let's Chat
                    </button>
                  )}
                  <a href="https://voicedots.io/" target="_blank" rel="noopener noreferrer" className="vd-watermark">
                    Powered by VoiceDots
                  </a>
                </>
              ) : (
                <>
                  <div className="vd-active-controls">
                    <button onClick={conversation.toggleMic} className="vd-mic-btn">
                      {conversation.micMuted ? <MicOff color="red" /> : <Mic />}
                    </button>
                    <button onClick={conversation.stop} className="vd-end-btn">
                      <Square size={16} fill="currentColor" /> End Call
                    </button>
                  </div>
                  <a href="https://voicedots.io/" target="_blank" rel="noopener noreferrer" className="vd-watermark">
                    Powered by VoiceDots
                  </a>
                </>
              )}
            </div>
          </div>
        </div>
      )}

      {/* ================= MINIMIZED PILL ================= */}
      {minimized && (
        <div className="vd-pill-wrapper" style={{ position: 'relative', display: 'inline-block' }}>
          
          {/* Temporary Message Prompt */}
          {!conversation.isConnected && msg.length > 0 && (
            <div className="vd-talk-prompt">
              {msg}
            </div>
          )}

          <button className="vd-pill" onClick={openWidget}>
            <div className={`vd-pill-icon-container ${conversation.isSpeaking ? 'pulse' : ''}`}>
              <div className="vd-pill-icon">
                <img src={logo} alt={`${pillName} logo`} className="vd-pill-logo" />
              </div>
            </div>
            <span className="vd-pill-text">{pillName}</span>
          </button>
        </div>
      )}
    </div>
  );
}
