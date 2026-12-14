import { X } from "lucide-preact";
import { WidgetPortal } from "../components/WidgetPortal";

export type WidgetVideo = { url: string; title: string; kind?: "page" };

/** Popup the agent opens during a call: a muted video (closes at the end), or a photo, PDF or sheet. */
type Props = { video: WidgetVideo | null; teamName: string; logo?: string; onClose: () => void; onSound: (audible: boolean) => void };

export default function VideoModal({ video, teamName, logo, onClose, onSound }: Props) {
  if (!video) return null;
  return (
    <WidgetPortal>
      <div role="dialog" aria-modal="true" aria-label={video.title}
        style={{ position: "fixed", inset: 0, zIndex: 2147483647, display: "flex", alignItems: "center",
          justifyContent: "center", padding: 16, background: "rgba(15,23,42,0.65)", pointerEvents: "auto" }}
        onClick={onClose}>
        <div onClick={(e: any) => e.stopPropagation()}
          style={{ width: "100%", maxWidth: 760, background: "#fff", borderRadius: 24, overflow: "hidden",
            boxShadow: "0 24px 60px rgba(46,16,101,0.35)", fontFamily: "Inter, system-ui, sans-serif", textAlign: "left" }}>
          <div style={{ display: "flex", alignItems: "center", gap: 12, padding: "14px 18px", background: "#7C3AED", color: "#fff" }}>
            {logo && (
              <div style={{ width: 36, height: 36, borderRadius: 18, background: "#fff", display: "flex", alignItems: "center", justifyContent: "center", flex: "none" }}>
                <img src={logo} alt="" style={{ width: "62%" }} />
              </div>
            )}
            <div style={{ flex: 1, minWidth: 0 }}>
              <div style={{ fontWeight: 700, fontSize: 18, lineHeight: 1.3, color: "#fff", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{video.title}</div>
              <div style={{ fontSize: 13, lineHeight: 1.3, color: "#EDE9FE" }}>{teamName}</div>
            </div>
            <button type="button" onClick={onClose} aria-label="Close"
              style={{ width: 36, height: 36, padding: 0, borderRadius: 18, border: 0, flex: "none", display: "flex", alignItems: "center",
                justifyContent: "center", cursor: "pointer", background: "rgba(255,255,255,0.18)", color: "#fff" }}>
              <X size={20} />
            </button>
          </div>
          <div style={{ padding: 12 }}>
            {video.kind === "page" ? (
              <iframe key={video.url} src={video.url} title={video.title} sandbox=""
                style={{ display: "block", width: "100%", height: "70vh", border: 0, borderRadius: 16, background: "#f5f3ff" }} />
            ) : (
              <video key={video.url} src={video.url} autoPlay muted playsInline controls preload="auto"
                // Starts muted (Preact does not reliably reflect `muted`, so set it once); the visitor may unmute.
                ref={(el: HTMLVideoElement | null) => { if (el && !el.dataset.ready) { el.dataset.ready = "1"; el.muted = true; } }}
                onVolumeChange={(e: any) => onSound(!e.currentTarget.muted && e.currentTarget.volume > 0)}
                onEnded={onClose}
                style={{ display: "block", width: "100%", maxHeight: "70vh", borderRadius: 16, background: "#000" }} />
            )}
          </div>
          <div style={{ padding: "0 18px 12px", textAlign: "center", fontSize: 12, color: "#9CA3AF" }}>Powered by VoiceDots</div>
        </div>
      </div>
    </WidgetPortal>
  );
}
