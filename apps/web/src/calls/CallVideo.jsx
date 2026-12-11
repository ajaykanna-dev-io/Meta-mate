import { useEffect, useRef } from "react";
export default function CallVideo({
  stream,
  remoteVideo,
  hasHuman,
  speaking = false,
  muted = false,
  cameraOn,
  onToggleCamera,
  ended,
  roleLabel = "You",
  remoteLabel = "Team Member",
  vertical = false,
}) {
  const local = useRef(null);
  useEffect(() => {
    if (local.current) local.current.srcObject = cameraOn ? stream : null;
  }, [stream, cameraOn]);
  return (
    <div
      className={
        vertical
          ? "grid h-full min-h-[260px] flex-1 grid-rows-2 gap-3"
          : "flex shrink-0 flex-wrap items-center justify-end gap-2.5"
      }
      aria-label="Live call participants"
    >
      <div
        className={`relative overflow-hidden rounded-2xl border bg-[#0b1810]/95 text-white shadow-lg backdrop-blur-md transition ${
          vertical ? "h-full w-full min-h-[120px]" : "h-24 w-40"
        } ${
          !muted && !ended ? "border-[#d8f25a]/45" : "border-white/15"
        }`}
      >
        <video
          className="h-full w-full object-cover"
          ref={local}
          autoPlay
          muted
          playsInline
          aria-label="Your live camera"
        />
        {!cameraOn && (
          <div className="absolute inset-0 flex flex-col items-center justify-center bg-gradient-to-b from-[#13291c] to-[#0b1810]">
            <span
              className={`flex items-center justify-center rounded-full border border-white/15 bg-white/10 font-semibold text-[#e8f3ec] ${
                vertical ? "h-14 w-14 text-base" : "h-9 w-9 text-xs"
              }`}
            >
              {roleLabel.slice(0, 2).toUpperCase()}
            </span>
            {vertical && (
              <span className="mt-2 text-xs font-medium text-[#b7d3c2]">
                Camera off
              </span>
            )}
          </div>
        )}
        <div className="absolute inset-x-2.5 bottom-2.5 flex items-center justify-between gap-1">
          <span className="inline-flex items-center gap-1.5 rounded-lg bg-black/75 px-2 py-1 text-[11px] font-medium text-white">
            <span
              className={`h-2 w-2 rounded-full ${
                muted ? "bg-rose-400" : "bg-[#d8f25a]"
              }`}
            />
            {roleLabel}
          </span>
          {!ended && (
            <button
              type="button"
              className="rounded-lg border border-white/15 bg-black/75 px-2 py-1 text-[11px] font-medium text-[#d8f25a] hover:bg-[#d8f25a] hover:text-[#0e2216]"
              onClick={onToggleCamera}
            >
              {cameraOn ? "Cam off" : "Cam on"}
            </button>
          )}
        </div>
      </div>

      <div
        className={`relative flex items-center justify-center overflow-hidden rounded-2xl border bg-[#0b1810]/95 text-white shadow-lg backdrop-blur-md transition ${
          vertical ? "h-full w-full min-h-[120px]" : "h-24 w-44"
        } ${
          speaking || hasHuman
            ? "border-[#d8f25a] ring-2 ring-[#d8f25a]/30"
            : "border-white/15"
        }`}
      >
        {hasHuman ? (
          <>
            <video
              className="h-full w-full object-cover"
              ref={remoteVideo}
              autoPlay
              muted
              playsInline
              aria-label="Remote participant live video"
            />
            <div className="absolute inset-x-2.5 bottom-2.5 flex items-center justify-between">
              <span className="inline-flex items-center gap-1.5 rounded-lg bg-black/75 px-2 py-1 text-[11px] font-medium text-white">
                <span className="h-2 w-2 animate-pulse rounded-full bg-emerald-400" />
                {remoteLabel} · Live
              </span>
            </div>
          </>
        ) : (
          <div className="flex h-full w-full flex-col items-center justify-center bg-gradient-to-b from-[#163122] to-[#0b1810] px-3">
            <span
              className={`flex items-center justify-center rounded-2xl bg-[#d8f25a] font-bold text-[#0e2216] ${
                vertical ? "h-14 w-14 text-2xl" : "h-9 w-9 text-sm"
              } ${
                speaking ? "animate-pulse ring-4 ring-[#d8f25a]/25" : ""
              }`}
            >
              m
            </span>
            {vertical && (
              <p className="mt-2.5 text-xs font-medium text-[#b7d3c2]">
                Voice &amp; walkthrough
              </p>
            )}
            <div className="absolute inset-x-2.5 bottom-2.5 flex items-center justify-between">
              <span className="inline-flex items-center gap-1.5 rounded-lg bg-black/75 px-2 py-1 text-[11px] font-medium text-[#e8f3ec]">
                <span
                  className={`h-2 w-2 rounded-full ${
                    speaking ? "animate-pulse bg-[#d8f25a]" : "bg-emerald-400"
                  }`}
                />
                MetaMate AI
              </span>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
