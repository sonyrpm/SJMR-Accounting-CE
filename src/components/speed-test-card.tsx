import { useCallback, useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui";
import { lanAuthHeaders } from "@/lib/lan-sql";
import { autoSpeedOn, setAutoSpeed } from "@/lib/auto-speed";
import { LEVEL_COLOR, PINGS, benchmarkOf, pathWords, readSpeedHistory, runSpeedTest, speedVerdict, writeSpeedHistory, type SpeedLevel, type SpeedResult, type SpeedStep } from "@/lib/speed-test";

/** Fix 302: a half-circle gauge. 0 = left (red), 100 = right (green). */
const CX = 130;
const CY = 120;
const R = 96;
const point = (score: number, radius = R) => {
  const a = Math.PI * (1 - score / 100);
  return [CX + radius * Math.cos(a), CY - radius * Math.sin(a)] as const;
};
const arc = (from: number, to: number) => {
  const [x0, y0] = point(from);
  const [x1, y1] = point(to);
  return `M ${x0.toFixed(2)} ${y0.toFixed(2)} A ${R} ${R} 0 0 1 ${x1.toFixed(2)} ${y1.toFixed(2)}`;
};
const BANDS: { from: number; to: number; color: string }[] = [
  { from: 0, to: 15, color: LEVEL_COLOR.bad },
  { from: 15, to: 40, color: LEVEL_COLOR.slow },
  { from: 40, to: 65, color: LEVEL_COLOR.fair },
  { from: 65, to: 85, color: LEVEL_COLOR.good },
  { from: 85, to: 100, color: LEVEL_COLOR.great },
];

export function SpeedGauge({ score, level, busy }: { score: number | null; level: SpeedLevel | null; busy: boolean }) {
  const shown = score ?? 0;
  const [nx, ny] = point(shown, R - 18);
  const color = level ? LEVEL_COLOR[level] : "#94a3b8";
  return (
    <svg viewBox="0 0 260 170" role="img" aria-label={score == null ? "Speed gauge, not measured yet" : `Speed gauge, ${score} out of 100`} className="mx-auto w-full max-w-[360px]">
      <path d={arc(0, 100)} fill="none" stroke="currentColor" strokeOpacity={0.08} strokeWidth={22} strokeLinecap="round" />
      {BANDS.map((b) => (
        <path key={b.from} d={arc(b.from + 0.6, b.to - 0.6)} fill="none" stroke={b.color} strokeOpacity={score == null ? 0.35 : 0.9} strokeWidth={14} />
      ))}
      <text x={CX - R} y={CY + 22} textAnchor="middle" fontSize="10" fill="currentColor" fillOpacity={0.6}>Slow</text>
      <text x={CX + R} y={CY + 22} textAnchor="middle" fontSize="10" fill="currentColor" fillOpacity={0.6}>Fast</text>
      <g style={{ transition: "all 700ms cubic-bezier(.2,.8,.2,1)" }} className={busy ? "sjmr-gauge-busy" : ""}>
        <line x1={CX} y1={CY} x2={nx} y2={ny} stroke={color} strokeWidth={4} strokeLinecap="round" />
      </g>
      <circle cx={CX} cy={CY} r={8} fill={color} />
      <circle cx={CX} cy={CY} r={3} fill="white" />
      <text x={CX} y={CY + 40} textAnchor="middle" fontSize="30" fontWeight="700" fill={color}>{score == null ? "–" : score}</text>
    </svg>
  );
}

const STEP_TEXT: Record<SpeedStep, string> = { response: "Checking the response time", download: "Checking the download speed", upload: "Checking the upload speed" };

function Tile({ label, value, unit, hint, tone }: { label: string; value: string; unit: string; hint: string; tone: string }) {
  return (
    <div className="rounded-lg border border-border bg-surface p-3">
      <div className="text-xs font-medium uppercase tracking-wide text-muted">{label}</div>
      <div className="mt-1 flex items-baseline gap-1">
        <span className="text-xl font-semibold tabular-nums" style={{ color: tone }}>{value}</span>
        <span className="text-xs text-muted">{unit}</span>
      </div>
      <div className="mt-0.5 text-xs text-muted">{hint}</div>
    </div>
  );
}

const fmt = (n: number | null, digits = 1) => (n == null ? "–" : n >= 100 ? String(Math.round(n)) : n.toFixed(digits));

/** Settings > Display: measures this window's connection to the main PC and shows it on a gauge (green fast, red slow). Changes no data. */
export function SpeedTestCard() {
  const [history, setHistory] = useState<SpeedResult[]>([]);
  const [result, setResult] = useState<SpeedResult | null>(null);
  const [step, setStep] = useState<{ step: SpeedStep; done: number; total: number } | null>(null);
  const [error, setError] = useState("");
  const [auto, setAuto] = useState(true);
  const running = useRef(false);

  useEffect(() => {
    setAuto(autoSpeedOn());
    const list = readSpeedHistory();
    setHistory(list);
    if (list[0]) setResult(list[0]);
  }, []);

  const run = useCallback(async () => {
    if (running.current) return;
    running.current = true;
    setError("");
    setStep({ step: "response", done: 0, total: PINGS });
    try {
      const headers = await lanAuthHeaders();
      const next = await runSpeedTest((url, init) => fetch(url, init), headers, (s, done, total) => setStep({ step: s, done, total }));
      setResult(next);
      const list = [next, ...readSpeedHistory()].slice(0, 8);
      writeSpeedHistory(list);
      setHistory(list);
    } catch (err) {
      setError(err instanceof Error ? err.message : "The test could not run.");
    } finally {
      running.current = false;
      setStep(null);
    }
  }, []);

  const verdict = result ? speedVerdict(result) : null;
  const tone = verdict ? LEVEL_COLOR[verdict.level] : "#94a3b8";
  const busy = step != null;
  const pct = step ? Math.round(((["response", "download", "upload"].indexOf(step.step) + step.done / Math.max(1, step.total)) / 3) * 100) : 0;
  return (
    <div className="space-y-4 rounded-lg border border-border p-4" data-speed-test="">
      <div>
        <h3 className="text-sm font-semibold">Network speed test</h3>
        <p className="text-xs text-muted">Measures the connection between this device and the main PC: response time, download and upload. It reads no books and changes nothing. Run it where the program feels slow.</p>
      </div>
      <SpeedGauge score={verdict && !busy ? verdict.score : busy ? null : null} level={verdict && !busy ? verdict.level : null} busy={busy} />
      <div className="text-center">
        {busy && step ? (
          <>
            <div className="text-sm font-semibold">{STEP_TEXT[step.step]}…</div>
            <div className="mx-auto mt-2 h-1.5 w-56 overflow-hidden rounded-full bg-black/10">
              <div className="h-full rounded-full bg-primary transition-all duration-300" style={{ width: `${Math.max(4, pct)}%` }} />
            </div>
          </>
        ) : verdict ? (
          <>
            <div className="text-lg font-semibold" style={{ color: tone }}>{verdict.title}</div>
            <p className="mx-auto mt-1 max-w-md text-xs text-muted">{verdict.advice}</p>
          </>
        ) : (
          <p className="text-xs text-muted">Not measured yet. Press Run speed test.</p>
        )}
      </div>
      {result && !busy ? (
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-5">
          <Tile label="Response" value={fmt(result.rttMs, 0)} unit="ms" hint={result.lost ? `${result.lost} of ${result.pings} lost` : `spread ${result.jitterMs} ms`} tone={tone} />
          <Tile label="Download" value={fmt(result.downMbps)} unit="Mbit/s" hint="main PC to this device" tone={tone} />
          <Tile label="Upload" value={fmt(result.upMbps)} unit="Mbit/s" hint="this device to main PC" tone={tone} />
          {(() => {
            const w = pathWords(result.path);
            return <Tile label="Route" value={w.value} unit="" hint={w.hint} tone={w.good === true ? LEVEL_COLOR.great : w.good === false ? LEVEL_COLOR.fair : "#64748b"} />;
          })()}
          <Tile label="Main PC" value={result.dbMs == null ? "–" : fmt(result.dbMs, 0)} unit="ms" hint={result.dbMs != null && result.dbMs > 800 ? "busy" : "reads its books"} tone={result.dbMs != null && result.dbMs > 800 ? LEVEL_COLOR.slow : tone} />
        </div>
      ) : null}
      {result && !busy ? (() => {
        const b = benchmarkOf(result);
        return b ? (
          <p className="text-center text-xs text-muted">
            Compared with what the app needs over the VPN (about {b.refMbps} Mbit/s is plenty): <b>{b.pct}%</b>. Tailscale publishes no speed limit for its free plan; this is SJMR's own reference.
          </p>
        ) : null;
      })() : null}
      {verdict && !busy ? (
        <p className="text-center text-xs text-muted">
          {verdict.cause === "network" ? "The slowness is in the network between this device and the main PC." : verdict.cause === "main-pc" ? "The slowness is in the main PC itself." : verdict.cause === "offline" ? "No answer from the main PC." : "Nothing slow found."}
          {" "}Tested {new Date(result!.at).toLocaleString()}.
        </p>
      ) : null}
      {error ? <p className="text-center text-xs text-red-600">{error}</p> : null}
      <div className="flex justify-center">
        <Button type="button" onClick={() => void run()} disabled={busy}>{busy ? "Testing…" : result ? "Run again" : "Run speed test"}</Button>
      </div>
      <label className="flex items-start gap-2 text-xs text-muted">
        <input type="checkbox" className="mt-0.5" checked={auto} onChange={(e) => { setAuto(e.target.checked); setAutoSpeed(e.target.checked); }} />
        <span>Check my connection by itself a few seconds after sign-in on a phone or another PC, and tell me when it is slow (about 5 seconds, at most every 30 minutes).</span>
      </label>
      {history.length > 1 ? (
        <div className="border-t border-border pt-3">
          <div className="mb-1 text-xs font-medium uppercase tracking-wide text-muted">Last tests</div>
          <ul className="space-y-1">
            {history.map((h) => {
              const v = speedVerdict(h);
              return (
                <li key={h.at} className="flex items-center justify-between text-xs">
                  <span className="flex items-center gap-2"><span className="inline-block h-2 w-2 rounded-full" style={{ background: LEVEL_COLOR[v.level] }} />{new Date(h.at).toLocaleString()}</span>
                  <span className="tabular-nums text-muted">{v.title} · {h.rttMs} ms · {fmt(h.downMbps)} / {fmt(h.upMbps)} Mbit/s</span>
                </li>
              );
            })}
          </ul>
        </div>
      ) : null}
    </div>
  );
}
