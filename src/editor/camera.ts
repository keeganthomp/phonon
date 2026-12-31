import {
  clamp,
  drumLane,
  kit,
  maxPitch,
  minPitch,
  type Note,
} from "../score/score.ts";

// The strip of bar numbers along the top, in pixels.
export const ruler = 24;

const minSpan = 8;
const minRows = 14;
const openRow = (lane: number) => (lane === 2 ? 43 : 64);

// Which steps and rows are on screen, and where. The view glides toward its
// aim. Positions are in steps and rows, so scrolling never disturbs a note.
export function createCamera(total: () => number) {
  const view = { x: 0, span: 64, mid: 60, rows: 16 };
  const aim = { ...view };
  const camera = {
    lane: 0,
    width: 0,
    height: 0,
    ratio: 0,
    // Room for the note names on the left.
    gutter: 44,
    view,
    aim,
    total,
    // Pixels to a step, and to a row.
    sx: () => (camera.width - camera.gutter) / view.span,
    sy: () => (camera.height - ruler) / view.rows,
    px: (step: number) => camera.gutter + (step - view.x) * camera.sx(),
    py: (row: number) => ruler + (view.mid + view.rows / 2 - row) * camera.sy(),
    stepAt: (x: number) => view.x + (x - camera.gutter) / camera.sx(),
    rowAt: (y: number) => view.mid + view.rows / 2 - (y - ruler) / camera.sy(),
    // How tall to draw a note.
    thickness: () =>
      clamp(camera.sy() * 0.76, 6, camera.lane === drumLane ? 30 : 22),

    resize(host: HTMLElement, canvas: HTMLCanvasElement) {
      camera.ratio = Math.min(2, devicePixelRatio);
      camera.width = host.clientWidth;
      camera.height = host.clientHeight;
      camera.gutter = camera.width < 600 ? 40 : 56;
      canvas.width = Math.round(camera.width * camera.ratio);
      canvas.height = Math.round(camera.height * camera.ratio);
    },
    clampSpan: (span: number) =>
      clamp(span, Math.min(minSpan, total()), total()),
    // Keep the aim on the loop and the piano.
    settle() {
      aim.span = camera.clampSpan(aim.span);
      aim.x = clamp(aim.x, 0, total() - aim.span);
      if (camera.lane !== drumLane)
        aim.mid = clamp(
          aim.mid,
          minPitch + aim.rows / 2 - 1,
          maxPitch - aim.rows / 2 + 1,
        );
    },
    // Frame the part when it opens. Afterwards move only as far as needed, so
    // a note stays under the finger that placed it.
    fit(notes: Note[], whole: boolean) {
      if (camera.lane === drumLane) {
        aim.rows = kit.length;
        aim.mid = 3;
        return;
      }
      let low = Infinity,
        high = -Infinity;
      for (const [, pitch] of notes) {
        low = Math.min(low, pitch);
        high = Math.max(high, pitch);
      }
      if (low === Infinity) low = high = openRow(camera.lane);
      if (whole) {
        const most = Math.max(minRows, Math.floor((camera.height - ruler) / 9));
        aim.rows = clamp(high - low + 6, minRows, most);
        aim.mid = (low + high) / 2;
      } else if (high - low + 3 <= aim.rows) {
        const half = aim.rows / 2 - 1.5;
        aim.mid = clamp(aim.mid, high - half, low + half);
      }
    },
  };
  return camera;
}
export type Camera = ReturnType<typeof createCamera>;
