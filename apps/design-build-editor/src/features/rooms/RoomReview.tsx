'use client';
import { useRef, useState } from 'react';
import { House } from 'lucide-react';
import { getPascalStores } from 'design-build-simplified-viewer-shell';
import { analyzeRooms, type Junction, type RoomLevel } from './room-analysis';
import styles from '../furniture/PlacementReview.module.css';

export type ExtractionReview = {
  completionIssues?: { reason: string }[];
  completionReviews?: {
    reason: string;
    centrelineStartPascal: { x: number; y: number };
    centrelineEndPascal: { x: number; y: number };
  }[];
};
function scene() {
  return getPascalStores().useScene.getState() as unknown as {
    nodes: Record<string, any>;
    updateNode(id: string, patch: Record<string, unknown>): void;
  };
}
export function RoomReview({ onChange, source }: { onChange: () => void; source?: ExtractionReview }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [levels, setLevels] = useState<RoomLevel[]>([]);
  const [index, setIndex] = useState(0);
  const [selected, setSelected] = useState('');
  const [message, setMessage] = useState('');
  const refresh = () => setLevels(analyzeRooms(scene().nodes).levels);
  const level = levels[index] ?? levels[0];
  const points = level?.runs.flatMap((r) => [r.a, r.b]) ?? [];
  const x = points.map((p) => p[0]),
    y = points.map((p) => p[1]);
  const left = Math.min(...x),
    top = Math.min(...y);
  const w = Math.max(...x) - left + 1,
    h = Math.max(...y) - top + 1;
  const unit = Math.max(w, h) / 100;
  const junction = level?.junctions.find((j) => j.key === selected);
  function decide(j: Junction, choice: Junction['choice']) {
    const state = scene(),
      host = j.walls[0];
    const current = analyzeRooms(state.nodes).levels.find((l) => l.id === level.id);
    if (!current?.junctions.some((c) => c.key === j.key)) {
      setMessage('The wall changed. Check the updated plan.');
      refresh();
      return;
    }
    const metadata = state.nodes[host].metadata ?? {};
    const roomJunctions = { ...metadata.roomJunctions };
    if (choice === 'review') delete roomJunctions[j.key];
    else roomJunctions[j.key] = choice;
    state.updateNode(host, { metadata: { ...metadata, roomJunctions } });
    setMessage('Room analysis updated. Wall geometry is unchanged.');
    refresh();
    onChange();
  }
  return (
    <>
      <button
        className="db-gemini-export-btn"
        type="button"
        aria-label="Review room boundaries"
        title="Review room boundaries"
        onClick={() => {
          refresh();
          setSelected('');
          setMessage('');
          setIndex(0);
          dialog.current?.showModal();
        }}
      >
        <House size={15} />
        <span>Rooms</span>
      </button>
      <dialog
        className={styles.dialog}
        aria-label="Room boundaries"
        ref={dialog}
        onKeyDown={(e) => e.stopPropagation()}
      >
        <header>
          <h2>Room boundaries</h2>
          {levels.length > 1 && (
            <select
              aria-label="Level"
              value={index}
              onChange={(e) => {
                setIndex(Number(e.target.value));
                setSelected('');
              }}
            >
              {levels.map((l, i) => (
                <option key={l.id} value={i}>
                  {scene().nodes[l.id]?.name || 'Level ' + (i + 1)}
                </option>
              ))}
            </select>
          )}
          <button type="button" onClick={refresh}>
            Recheck
          </button>
          <button type="button" onClick={() => dialog.current?.close()}>
            Close
          </button>
        </header>
        {level ? (
          <>
            <p>
              {level.rooms.filter((r) => !r.inferred).length} closed ·{' '}
              {level.rooms.filter((r) => r.inferred).length} possible rooms · {level.ends.length} open ends
            </p>
            <section>
              <svg
                role="img"
                aria-label="Level plan with room boundaries"
                viewBox={[left - 0.5, top - 0.5, w, h].join(' ')}
              >
                {level.rooms.map((r) => (
                  <path
                    key={r.id}
                    d={[r.polygon, ...r.holes].map((ring) => 'M' + ring.join(' ') + 'Z').join(' ')}
                    fillRule="evenodd"
                    fill={r.inferred ? '#fde7b6' : '#a3e3d9'}
                  >
                    <title>
                      {r.area.toFixed(1)} m² · {r.inferred ? 'Possible' : 'Closed'}
                    </title>
                  </path>
                ))}
                {level.runs.map((r, i) => (
                  <line
                    key={i}
                    x1={r.a[0]}
                    y1={r.a[1]}
                    x2={r.b[0]}
                    y2={r.b[1]}
                    stroke="#32455b"
                    strokeWidth={Math.max(0.06, unit * 0.2)}
                  />
                ))}
                {level.ends.map(([a, b], i) => (
                  <circle key={i} cx={a} cy={b} r={unit * 0.68} fill="#c74339" />
                ))}
                {level.junctions.map((j) => (
                  <circle
                    key={j.key}
                    cx={j.point[0]}
                    cy={j.point[1]}
                    r={unit * 0.95}
                    style={{ cursor: 'pointer' }}
                    fill={j.choice === 'boundary' ? '#087361' : j.choice === 'open' ? '#c74339' : '#b56400'}
                    onClick={() => setSelected(j.key)}
                  />
                ))}
                {junction && (
                  <circle
                    pointerEvents="none"
                    cx={junction.point[0]}
                    cy={junction.point[1]}
                    r={unit * 2.5}
                    strokeWidth={unit * 0.6}
                    stroke="#2f4ed6"
                    fill="none"
                  />
                )}
              </svg>
              <div className={styles.list}>
                <strong>Review junctions</strong>
                <p>
                  Amber rooms depend on small gaps. Red dots mark open ends. Keep a gap open or count it as a
                  room boundary. Neither choice adds a wall.
                </p>
                <div role="status">{message}</div>
                {junction && (
                  <header
                    style={{
                      marginBottom: 10,
                      position: 'sticky',
                      top: 0,
                      background: 'white',
                      paddingBlock: 6,
                    }}
                  >
                    <strong>
                      Junction {level.junctions.indexOf(junction) + 1} · {Math.round(junction.gap * 1000)} mm
                    </strong>
                    <button
                      type="button"
                      aria-pressed={junction.choice === 'boundary'}
                      onClick={() => decide(junction, 'boundary')}
                    >
                      Room boundary only
                    </button>
                    <button
                      type="button"
                      aria-pressed={junction.choice === 'open'}
                      onClick={() => decide(junction, 'open')}
                    >
                      Keep open
                    </button>
                    {junction.choice !== 'review' && (
                      <button type="button" onClick={() => decide(junction, 'review')}>
                        Reset decision
                      </button>
                    )}
                  </header>
                )}
                {!level.junctions.length && <p>No small junction gaps to review.</p>}
                {level.junctions.map((j, i) => (
                  <button
                    type="button"
                    key={j.key}
                    onClick={() => setSelected(j.key)}
                    aria-pressed={selected === j.key}
                  >
                    <span>
                      {i + 1}. {Math.round(j.gap * 1000)} mm gap
                    </span>
                    <span>
                      {j.choice === 'review' ? 'Review' : j.choice === 'open' ? 'Open' : 'Boundary'}
                    </span>
                  </button>
                ))}
              </div>
            </section>
            <p>
              Room areas follow wall centrelines. Small enclosures may be shafts or closets. Doors on
              continuous walls keep their openings.
            </p>
          </>
        ) : (
          <p>No wall geometry on this plan.</p>
        )}
        {!!(source?.completionReviews?.length || source?.completionIssues?.length) && (
          <details>
            <summary>
              Import review · {source.completionReviews?.length ?? 0} wall proposals held back
            </summary>
            <div className={styles.list}>
              {Array.from(new Set(source.completionIssues?.map((i) => i.reason))).map((reason) => (
                <p key={reason}>{reason}</p>
              ))}
              {source.completionReviews?.map((r, i) => (
                <p key={i}>
                  {r.reason} · {r.centrelineStartPascal.x.toFixed(2)}, {r.centrelineStartPascal.y.toFixed(2)}{' '}
                  → {r.centrelineEndPascal.x.toFixed(2)}, {r.centrelineEndPascal.y.toFixed(2)} m
                </p>
              ))}
            </div>
          </details>
        )}
      </dialog>
    </>
  );
}
