import { X } from "lucide-preact";
import { WidgetPortal } from "../components/WidgetPortal";

export type WidgetVideo = { url: string; title: string };

/** Muted college video the agent opens during a call. Streams; closes itself at the end. */
export default function VideoModal({ video, onClose }: { video: WidgetVideo | null; onClose: () => void }) {
  if (!video) return null;
  return (
    <WidgetPortal>
      <div role="dialog" aria-modal="true" aria-label={video.title}
        style={{ position: "fixed", inset: 0, zIndex: 2147483647, display: "flex", alignItems: "center",
          justifyContent: "center", padding: 16, background: "rgba(15,23,42,0.65)", pointerEvents: "auto" }}
        onClick={onClose}>
        <div onClick={(e: any) => e.stopPropagation()}
          style={{ position: "relative", width: "100%", maxWidth: 720, background: "#000", borderRadius: 16,
            overflow: "hidden", boxShadow: "0 20px 60px rgba(0,0,0,0.5)" }}>
          <video key={video.url} src={video.url} autoPlay muted playsInline controls preload="auto"
            // Preact does not reliably reflect `muted`; set the property so it can never play aloud.
            ref={(el: HTMLVideoElement | null) => { if (el) { el.muted = true; el.defaultMuted = true; } }}
            onVolumeChange={(e: any) => { e.currentTarget.muted = true; }}
            onEnded={onClose}
            style={{ display: "block", width: "100%", maxHeight: "75vh", background: "#000" }} />
          <button type="button" onClick={onClose} aria-label="Close video"
            style={{ position: "absolute", top: 8, right: 8, width: 36, height: 36, borderRadius: 18, border: 0,
              display: "flex", alignItems: "center", justifyContent: "center", cursor: "pointer",
              background: "rgba(0,0,0,0.65)", color: "#fff" }}>
            <X size={20} />
          </button>
        </div>
      </div>
    </WidgetPortal>
  );
}
