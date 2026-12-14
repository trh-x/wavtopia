import { useEffect, useRef, useState } from "react";
import {
  PlayPauseButton,
  SoloButton,
  StopButton,
} from "@/components/waveform/WaveformDisplay/buttons";
import { usePlayUsage } from "@/hooks/usePlayUsage";
import type { Source } from "./muting";
import { useModulePlayback, type ModulePlaybackValue } from "./context";
import { BAR_GAP, BAR_WIDTH, barHeights } from "./peaks";

interface ModuleWaveformProps {
  trackId: string;
  stemId?: string;
  waveformData: number[];
  /** The stored render's length in seconds, which the waveform spans. */
  duration?: number;
  height?: number;
  color?: string;
  progressColor?: string;
}

/**
 * A waveform for the module player: the stored peaks, with the player's
 * position, for the full track or a stem. Clicking it seeks.
 */
export function ModuleWaveform(props: ModuleWaveformProps) {
  const playback = useModulePlayback();
  if (!playback) return null;
  return <ModuleWaveformView {...props} playback={playback} />;
}

function ModuleWaveformView({
  trackId,
  stemId,
  waveformData,
  duration = 0,
  height = 128,
  color = "#1f2937",
  progressColor = "#4f46e5",
  playback,
}: ModuleWaveformProps & { playback: ModulePlaybackValue }) {
  const source: Source = stemId ? { stemId } : "full";
  const isFullTrack = !stemId;
  const ready = playback.status === "ready";
  const isPlaying = playback.isPlaying(source);
  const isMuted = playback.isMuted(source);

  usePlayCounting(playback, source, trackId, stemId);

  return (
    <div className="flex items-center gap-4 group">
      <div className="flex gap-2">
        <PlayPauseButton
          isWaveformLoading={!ready}
          isWaveformReady={ready}
          isPlaying={isPlaying}
          isMuted={isMuted}
          onClick={() => playback.togglePlay(source)}
        />
        {isFullTrack ? (
          <StopButton
            isWaveformLoading={!ready}
            isWaveformReady={ready}
            isPlaying={playback.playing}
            getCurrentTime={playback.getSeconds}
            context={{ type: "synced" }}
            onClick={playback.stop}
          />
        ) : (
          <SoloButton
            isWaveformLoading={!ready}
            isWaveformReady={ready}
            isPlaying={isPlaying}
            isMuted={isMuted}
            isSoloed={playback.isSoloed(stemId)}
            onClick={() => playback.toggleSolo(stemId)}
          />
        )}
      </div>
      <PeaksCanvas
        peaks={waveformData}
        duration={duration}
        height={height}
        color={color}
        progressColor={progressColor}
        playback={playback}
        className={`flex-grow ${
          isPlaying ? (isMuted ? "opacity-60" : "") : "opacity-70"
        } ${ready ? "cursor-pointer" : ""}`}
      />
    </div>
  );
}

/**
 * Counts a play for this waveform after it's been heard for a while, as the
 * MP3 players do (see usePlayUsage and isAudible).
 */
function usePlayCounting(
  playback: ModulePlaybackValue,
  source: Source,
  trackId: string,
  stemId: string | undefined
) {
  const heard = playback.isHeard(source);
  const { startMonitoring, stopMonitoring, cleanup } = usePlayUsage({
    trackId,
    stemId,
    isStreamable: playback.mode === "preview",
  });

  useEffect(() => {
    if (heard) startMonitoring();
    else stopMonitoring();
    // The monitoring functions change on every render; only a change in
    // whether the waveform is heard matters
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [heard]);

  // Count what was heard when leaving the page
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => cleanup, []);
}

function PeaksCanvas({
  peaks,
  duration,
  height,
  color,
  progressColor,
  playback,
  className,
}: {
  peaks: number[];
  duration: number;
  height: number;
  color: string;
  progressColor: string;
  playback: ModulePlaybackValue;
  className: string;
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [width, setWidth] = useState(0);

  // Follow the canvas's width
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const observer = new ResizeObserver(([entry]) =>
      setWidth(Math.floor(entry.contentRect.width))
    );
    observer.observe(canvas);
    return () => observer.disconnect();
  }, []);

  // Draw, and redraw each frame while the position moves
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || width === 0) return;
    const ratio = window.devicePixelRatio || 1;
    canvas.width = width * ratio;
    canvas.height = height * ratio;
    const context = canvas.getContext("2d");
    if (!context) return;
    context.scale(ratio, ratio);
    const heights = barHeights(peaks, width);

    const draw = () => {
      const progress =
        duration > 0 ? Math.min(1, playback.getSeconds() / duration) : 0;
      const progressX = progress * width;
      context.clearRect(0, 0, width, height);
      heights.forEach((value, bar) => {
        const x = bar * (BAR_WIDTH + BAR_GAP);
        const barHeight = Math.max(1, value * height);
        context.fillStyle = x < progressX ? progressColor : color;
        context.beginPath();
        if (context.roundRect) {
          context.roundRect(x, (height - barHeight) / 2, BAR_WIDTH, barHeight, 2);
        } else {
          context.rect(x, (height - barHeight) / 2, BAR_WIDTH, barHeight);
        }
        context.fill();
      });
      // The cursor
      context.fillStyle = progressColor;
      context.fillRect(Math.min(progressX, width - 1), 0, 1, height);
    };

    let frame = 0;
    const loop = () => {
      draw();
      frame = playback.playing ? requestAnimationFrame(loop) : 0;
    };
    loop();
    // Redraw when the position jumps or playback starts or stops
    const unsubscribe = playback.subscribe(() => {
      if (frame === 0) loop();
    });
    return () => {
      unsubscribe();
      cancelAnimationFrame(frame);
    };
  }, [peaks, width, height, color, progressColor, duration, playback]);

  const handleClick = (event: React.MouseEvent<HTMLCanvasElement>) => {
    if (playback.status !== "ready" || duration <= 0) return;
    const rect = event.currentTarget.getBoundingClientRect();
    const fraction = Math.min(1, Math.max(0, (event.clientX - rect.left) / rect.width));
    playback.seek(fraction * duration);
  };

  return (
    <canvas
      ref={canvasRef}
      onClick={handleClick}
      className={className}
      style={{ width: "100%", height: `${height}px`, minHeight: `${height}px` }}
    />
  );
}
