import React, { useEffect, useRef, useState } from 'react';
import { listenWindowMoved, openFileReference } from '../lib/bridge';
import type { FileAttachment } from '../lib/fileRefs';

export interface HangTagAnchorGroup {
  taskKey: string;
  anchorY: number;
  attachments: FileAttachment[];
}

interface HangTagOverlayProps {
  workspaceFile: string;
  cardRightX: number;
  groups: HangTagAnchorGroup[];
}

interface VerletNode {
  x: number;
  y: number;
  ox: number;
  oy: number;
}

interface SimTag {
  key: string;
  taskKey: string;
  groupIdx: number;
  groupSize: number;
  anchorX: number;
  anchorY: number;
  halfCord: number;
  bodyLen: number;
  nodes: [VerletNode, VerletNode, VerletNode, VerletNode];
}

const HOVER_INTENT_MS = 220;
const LEAVE_GRACE_MS = 260;

export const HangTagOverlay: React.FC<HangTagOverlayProps> = ({
  workspaceFile,
  cardRightX,
  groups,
}) => {
  const [expandedTaskKey, setExpandedTaskKey] = useState<string | null>(null);
  const expandedRef = useRef<string | null>(null);
  expandedRef.current = expandedTaskKey;

  const hoverTimerRef = useRef<number | null>(null);
  const leaveTimerRef = useRef<number | null>(null);

  const simRef = useRef<SimTag[]>([]);
  const pathRefs = useRef<Record<string, SVGPathElement | null>>({});
  const pillRefs = useRef<Record<string, HTMLButtonElement | null>>({});
  const rafRef = useRef<number | null>(null);
  const idleFramesRef = useRef(0);

  const renderDom = () => {
    const expandedKey = expandedRef.current;
    for (const t of simRef.current) {
      const pathEl = pathRefs.current[t.key];
      const pillEl = pillRefs.current[t.key];
      if (!pathEl || !pillEl) continue;

      if (expandedKey === t.taskKey) {
        // Rigid upright horizontal stack for effortless clicking!
        const offsetY = (t.groupIdx - (t.groupSize - 1) / 2) * 31;
        const targetX = t.anchorX + 15;
        const targetY = t.anchorY + offsetY;
        const midX = (t.anchorX + targetX) * 0.5;
        pathEl.setAttribute(
          'd',
          `M ${t.anchorX.toFixed(1)} ${t.anchorY.toFixed(1)} Q ${midX.toFixed(1)} ${targetY.toFixed(1)} ${targetX.toFixed(1)} ${targetY.toFixed(1)}`
        );
        pillEl.style.transform = `translate(${Math.round(targetX - 6)}px, ${Math.round(targetY - 13)}px)`;
        pillEl.style.zIndex = String(60 + t.groupIdx);
      } else {
        const [n0, n1, n2, n3] = t.nodes;
        const cx = 2 * n1.x - 0.5 * (n0.x + n2.x);
        const cy = 2 * n1.y - 0.5 * (n0.y + n2.y);
        pathEl.setAttribute(
          'd',
          `M ${n0.x.toFixed(1)} ${n0.y.toFixed(1)} Q ${cx.toFixed(1)} ${cy.toFixed(1)} ${n2.x.toFixed(1)} ${n2.y.toFixed(1)}`
        );
        const angleDeg = (Math.atan2(n3.y - n2.y, n3.x - n2.x) * 180) / Math.PI;
        pillEl.style.transform = `translate(${Math.round(n2.x - 6)}px, ${Math.round(n2.y - 13)}px) rotate(${angleDeg.toFixed(1)}deg)`;
        pillEl.style.zIndex = String(30 + (t.groupSize - t.groupIdx));
      }
    }
  };

  const solveDistance = (
    a: VerletNode,
    b: VerletNode,
    targetDist: number,
    pinA: boolean,
    onlyStretch: boolean
  ) => {
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const dist = Math.hypot(dx, dy) || 0.0001;
    if (onlyStretch && dist <= targetDist) return;
    const diff = (dist - targetDist) / dist;
    if (pinA) {
      b.x -= dx * diff;
      b.y -= dy * diff;
    } else {
      a.x += dx * diff * 0.5;
      a.y += dy * diff * 0.5;
      b.x -= dx * diff * 0.5;
      b.y -= dy * diff * 0.5;
    }
  };

  const wakePhysics = () => {
    idleFramesRef.current = 0;
    if (rafRef.current !== null) return;
    let last = performance.now();

    const tick = (now: number) => {
      const dt = Math.min((now - last) / 1000, 0.02);
      last = now;
      const dt2 = dt * dt;
      const gravity = 1550;
      const damping = 0.962;
      let totalEnergy = 0;
      const expandedKey = expandedRef.current;

      for (const t of simRef.current) {
        if (expandedKey === t.taskKey) {
          // Sync resting Verlet nodes to expanded pose so release feels smooth
          const offsetY = (t.groupIdx - (t.groupSize - 1) / 2) * 31;
          t.nodes[0].x = t.anchorX;
          t.nodes[0].y = t.anchorY;
          t.nodes[1].x = t.anchorX + 9;
          t.nodes[1].y = t.anchorY + offsetY * 0.5;
          t.nodes[1].ox = t.nodes[1].x;
          t.nodes[1].oy = t.nodes[1].y;
          t.nodes[2].x = t.anchorX + 18;
          t.nodes[2].y = t.anchorY + offsetY;
          t.nodes[2].ox = t.nodes[2].x;
          t.nodes[2].oy = t.nodes[2].y;
          t.nodes[3].x = t.nodes[2].x + t.bodyLen;
          t.nodes[3].y = t.nodes[2].y;
          t.nodes[3].ox = t.nodes[3].x;
          t.nodes[3].oy = t.nodes[3].y;
          continue;
        }

        const [n0, n1, n2, n3] = t.nodes;
        n0.x = t.anchorX;
        n0.y = t.anchorY;
        n0.ox = t.anchorX;
        n0.oy = t.anchorY;

        const restRightForce = 460 + t.groupIdx * 65;

        for (let i = 1; i <= 3; i++) {
          const n = t.nodes[i];
          const vx = (n.x - n.ox) * damping;
          const vy = (n.y - n.oy) * damping;
          n.ox = n.x;
          n.oy = n.y;

          let ax = 0;
          let ay = gravity;
          if (i === 1) {
            ay = gravity * 0.72;
            ax = restRightForce * 0.2;
          } else if (i === 2) {
            ax = restRightForce * 0.65;
            ay = gravity * 0.95;
          } else {
            ax = restRightForce;
          }

          n.x += vx + ax * dt2;
          n.y += vy + ay * dt2;
          totalEnergy += vx * vx + vy * vy;
        }

        for (let iter = 0; iter < 8; iter++) {
          solveDistance(n0, n1, t.halfCord, true, true);
          solveDistance(n1, n2, t.halfCord, false, true);
          solveDistance(n2, n3, t.bodyLen, false, false);
          // Keep flying nodes inside top transparent stage so tags never clip at y=0
          for (let i = 1; i <= 3; i++) {
            if (t.nodes[i].y < 18) t.nodes[i].y = 18;
          }
        }
      }

      renderDom();

      if (totalEnergy < 0.005) {
        idleFramesRef.current++;
      } else {
        idleFramesRef.current = 0;
      }

      if (idleFramesRef.current > 20) {
        rafRef.current = null;
      } else {
        rafRef.current = requestAnimationFrame(tick);
      }
    };

    rafRef.current = requestAnimationFrame(tick);
  };

  // Build / update Verlet chains whenever groups or geometry change
  useEffect(() => {
    const prevMap = new Map(simRef.current.map((s) => [s.key, s]));
    const nextSim: SimTag[] = [];
    const anchorX = cardRightX - 13;

    for (const g of groups) {
      const count = g.attachments.length;
      g.attachments.forEach((att, idx) => {
        const key = `${g.taskKey}::${att.id}`;
        const existing = prevMap.get(key);
        const cordLen = 22 + idx * 4;
        const halfCord = cordLen / 2;
        const bodyLen = 40;

        if (existing) {
          const shiftX = anchorX - existing.anchorX;
          const shiftY = g.anchorY - existing.anchorY;
          existing.anchorX = anchorX;
          existing.anchorY = g.anchorY;
          existing.groupIdx = idx;
          existing.groupSize = count;
          if (Math.abs(shiftX) > 0.01 || Math.abs(shiftY) > 0.01) {
            existing.nodes[0].x = anchorX;
            existing.nodes[0].y = g.anchorY;
            existing.nodes[0].ox = anchorX;
            existing.nodes[0].oy = g.anchorY;
            // For huge layout jumps (>90px), teleport whole chain; for normal resize/scroll,
            // leave n1..n3 in world space so shrinking left makes the tag trail RIGHT (true inertia)!
            if (Math.abs(shiftX) > 90 || Math.abs(shiftY) > 90) {
              for (let i = 1; i <= 3; i++) {
                existing.nodes[i].x += shiftX;
                existing.nodes[i].y += shiftY;
                existing.nodes[i].ox += shiftX;
                existing.nodes[i].oy += shiftY;
              }
            } else {
              // Run 2 immediate solver passes so cord stays attached on the same paint frame
              const [n0, n1, n2, n3] = existing.nodes;
              for (let iter = 0; iter < 2; iter++) {
                solveDistance(n0, n1, existing.halfCord, true, true);
                solveDistance(n1, n2, existing.halfCord, false, true);
                solveDistance(n2, n3, existing.bodyLen, false, false);
              }
            }
          }
          nextSim.push(existing);
        } else {
          const initAngle = 0.62 + idx * 0.14;
          const n0 = { x: anchorX, y: g.anchorY, ox: anchorX, oy: g.anchorY };
          const n1 = {
            x: anchorX + Math.cos(initAngle) * halfCord,
            y: g.anchorY + Math.sin(initAngle) * halfCord + 2,
            ox: anchorX + Math.cos(initAngle) * halfCord,
            oy: g.anchorY + Math.sin(initAngle) * halfCord + 2,
          };
          const n2 = {
            x: anchorX + Math.cos(initAngle) * cordLen,
            y: g.anchorY + Math.sin(initAngle) * cordLen + 3,
            ox: anchorX + Math.cos(initAngle) * cordLen,
            oy: g.anchorY + Math.sin(initAngle) * cordLen + 3,
          };
          const n3 = {
            x: n2.x + Math.cos(initAngle + 0.1) * bodyLen,
            y: n2.y + Math.sin(initAngle + 0.1) * bodyLen,
            ox: n2.x + Math.cos(initAngle + 0.1) * bodyLen,
            oy: n2.y + Math.sin(initAngle + 0.1) * bodyLen,
          };
          nextSim.push({
            key,
            taskKey: g.taskKey,
            groupIdx: idx,
            groupSize: count,
            anchorX,
            anchorY: g.anchorY,
            halfCord,
            bodyLen,
            nodes: [n0, n1, n2, n3],
          });
        }
      });
    }

    simRef.current = nextSim;
    renderDom();
    wakePhysics();
  }, [groups, cardRightX]);

  // Re-render & wake when hover-intent rigid mode toggles
  useEffect(() => {
    renderDom();
    if (expandedTaskKey === null) {
      wakePhysics();
    }
  }, [expandedTaskKey]);

  // Feed native OS window movement into Verlet inertia (ONLY mounted when note has attachments!)
  useEffect(() => {
    let cancelled = false;
    let lastPos: { x: number; y: number } | null = null;
    let unlisten: (() => void) | null = null;

    listenWindowMoved((pos) => {
      if (lastPos) {
        const dpr = window.devicePixelRatio || 1;
        const dx = Math.max(-46, Math.min(46, ((pos.x - lastPos.x) / dpr) * 0.56));
        const dy = Math.max(-34, Math.min(34, ((pos.y - lastPos.y) / dpr) * 0.42));
        if (Math.abs(dx) > 0.2 || Math.abs(dy) > 0.2) {
          for (const t of simRef.current) {
            if (expandedRef.current === t.taskKey) continue;
            // Moving window right (+dx) makes trailing nodes lag left (-dx)!
            for (let i = 1; i <= 3; i++) {
              t.nodes[i].x -= dx;
              t.nodes[i].y -= dy;
            }
          }
          wakePhysics();
        }
      }
      lastPos = pos;
    }).then((u) => {
      if (cancelled) u();
      else unlisten = u;
    });

    return () => {
      cancelled = true;
      if (unlisten) unlisten();
      if (rafRef.current !== null) {
        cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
      if (hoverTimerRef.current !== null) {
        window.clearTimeout(hoverTimerRef.current);
        hoverTimerRef.current = null;
      }
      if (leaveTimerRef.current !== null) {
        window.clearTimeout(leaveTimerRef.current);
        leaveTimerRef.current = null;
      }
    };
  }, []);

  const handleTagEnter = (taskKey: string) => {
    if (leaveTimerRef.current !== null) {
      window.clearTimeout(leaveTimerRef.current);
      leaveTimerRef.current = null;
    }

    if (expandedRef.current !== taskKey) {
      if (hoverTimerRef.current !== null) window.clearTimeout(hoverTimerRef.current);
      hoverTimerRef.current = window.setTimeout(() => {
        setExpandedTaskKey(taskKey);
      }, HOVER_INTENT_MS);
    }
  };

  const handleTagLeave = () => {
    if (hoverTimerRef.current !== null) {
      window.clearTimeout(hoverTimerRef.current);
      hoverTimerRef.current = null;
    }
    if (leaveTimerRef.current !== null) window.clearTimeout(leaveTimerRef.current);
    leaveTimerRef.current = window.setTimeout(() => {
      setExpandedTaskKey(null);
    }, LEAVE_GRACE_MS);
  };

  return (
    <div className="pointer-events-none fixed inset-0 z-20 overflow-visible">
      {/* Live Flexible SVG Cords */}
      <svg className="absolute inset-0 w-full h-full overflow-visible pointer-events-none">
        {groups.flatMap((g) =>
          g.attachments.map((att) => {
            const key = `${g.taskKey}::${att.id}`;
            return (
              <path
                key={key}
                ref={(el) => {
                  pathRefs.current[key] = el;
                }}
                fill="none"
                stroke="currentColor"
                strokeOpacity={expandedTaskKey === g.taskKey ? '0.32' : '0.45'}
                strokeWidth="1.35"
                strokeLinecap="round"
              />
            );
          })
        )}
      </svg>

      {/* Punched Eyelets */}
      {groups.map((g) => (
        <div
          key={`eye-${g.taskKey}`}
          className="eyelet"
          style={{
            left: `${cardRightX - 18}px`,
            top: `${g.anchorY - 5}px`,
          }}
        />
      ))}

      {/* Safe-Zone Hover Corridor: keeps rigid expansion locked while moving cursor to click */}
      {groups.map((g) => {
        if (expandedTaskKey !== g.taskKey) return null;
        const halfStack = ((g.attachments.length - 1) * 31) / 2;
        const top = Math.max(4, Math.round(g.anchorY - halfStack - 22));
        const bottom = Math.round(g.anchorY + Math.max(halfStack + 24, 78));
        return (
          <div
            key={`zone-${g.taskKey}`}
            onPointerEnter={() => handleTagEnter(g.taskKey)}
            onPointerLeave={handleTagLeave}
            className="pointer-events-auto absolute"
            style={{
              left: `${Math.round(cardRightX - 20)}px`,
              top: `${top}px`,
              width: '170px',
              height: `${Math.max(56, bottom - top)}px`,
              zIndex: 50,
            }}
          />
        );
      })}

      {/* Style B Frosted Pill Hang-Tags */}
      {groups.flatMap((g) =>
        g.attachments.map((att) => {
          const key = `${g.taskKey}::${att.id}`;
          const isRigid = expandedTaskKey === g.taskKey;
          return (
            <button
              key={key}
              type="button"
              ref={(el) => {
                pillRefs.current[key] = el;
              }}
              onPointerEnter={() => handleTagEnter(g.taskKey)}
              onPointerLeave={handleTagLeave}
              onClick={(e) => {
                e.stopPropagation();
                void openFileReference(workspaceFile, att.target, false);
              }}
              onContextMenu={(e) => {
                e.preventDefault();
                e.stopPropagation();
                void openFileReference(workspaceFile, att.target, true);
              }}
              title={`${att.target}\n左键打开 · 右键在资源管理器中定位`}
              className={`frosted-tag pointer-events-auto ${isRigid ? 'frosted-tag-rigid' : ''}`}
            >
              <span
                className="w-2 h-2 rounded-full shrink-0"
                style={{ backgroundColor: att.color }}
              />
              <span className="max-w-[96px] truncate">{att.label}</span>
            </button>
          );
        })
      )}
    </div>
  );
};

export default HangTagOverlay;
