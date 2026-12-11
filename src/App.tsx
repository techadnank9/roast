import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { RealtimeChannel } from "@supabase/supabase-js";
import { callRoast, getVoiceToken, supabase, type Fight } from "./supabase";
import { startVoice, type VoiceSession } from "./voice";

const COMEBACK_SECONDS = 20;
const PROMPTS = [
  "Uber, but for borrowing your neighbor's ladder",
  "An AI that attends standup for me",
  "A todo app, but this time it's different",
  "Tinder for co-founders who hate each other",
  "Blockchain for my grandma's recipes",
];

type Tab = "all" | "live" | "projects" | "survived" | "destroyed";
type Flying = { id: number; emoji: string; left: number };

function speak(text: string) {
  try {
    if (!("speechSynthesis" in window)) return;
    window.speechSynthesis.cancel();
    const u = new SpeechSynthesisUtterance(text);
    u.rate = 1.05;
    u.pitch = 0.9;
    window.speechSynthesis.speak(u);
  } catch {
    // voice is a bonus, never a blocker
  }
}

function useTypewriter(text: string, active: boolean) {
  const [shown, setShown] = useState("");
  useEffect(() => {
    if (!active) {
      setShown(text);
      return;
    }
    setShown("");
    const words = text.split(" ");
    let i = 0;
    const timer = setInterval(() => {
      i += 1;
      setShown(words.slice(0, i).join(" "));
      if (i >= words.length) clearInterval(timer);
    }, 70);
    return () => clearInterval(timer);
  }, [text, active]);
  return { shown, done: shown.length >= text.length };
}

export default function App() {
  const [fights, setFights] = useState<Fight[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [tab, setTab] = useState<Tab>("all");
  const [query, setQuery] = useState("");
  const [pitch, setPitch] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [duelId, setDuelId] = useState<string | null>(null);
  const [duelFresh, setDuelFresh] = useState(false);
  const [voice, setVoice] = useState(true);
  const [online, setOnline] = useState(1);
  const [flying, setFlying] = useState<Flying[]>([]);
  const [promptIndex, setPromptIndex] = useState(0);
  const channelRef = useRef<RealtimeChannel | null>(null);
  const arenaRef = useRef<HTMLDivElement | null>(null);
  const flyId = useRef(0);
  const [air, setAir] = useState<{ id: string; name: string; state: "connecting" | "live" | "done" | "error" } | null>(null);
  const voiceRef = useRef<VoiceSession | null>(null);
  const [paused, setPaused] = useState(false);
  const [caption, setCaption] = useState("");
  const [muted, setMuted] = useState(false);
  const [autoIn, setAutoIn] = useState<number | null>(null);
  const autoDone = useRef(false);

  const togglePause = () => {
    setPaused((p) => {
      if (p) {
        voiceRef.current?.resume();
        window.speechSynthesis?.resume();
      } else {
        voiceRef.current?.pause();
        window.speechSynthesis?.pause();
      }
      return !p;
    });
  };

  const stopAir = useCallback(() => {
    voiceRef.current?.stop();
    voiceRef.current = null;
    setAir(null);
  }, []);

  // Click a project: the AI starts roasting it out loud.
  const roastLive = async (fight: Fight) => {
    voiceRef.current?.stop();
    voiceRef.current = null;
    window.speechSynthesis?.cancel();
    const name = fight.project_name ?? "this idea";
    setPaused(false);
    setCaption("");
    setMuted(false);
    autoDone.current = true;
    setAutoIn(null);
    setAir({ id: fight.id, name, state: "connecting" });
    try {
      const token = await getVoiceToken(fight.id);
      voiceRef.current = await startVoice(
        token,
        (state) => {
          if (state === "live") setAir((a) => (a && a.id === fight.id ? { ...a, state: "live" } : a));
          // Keep the stage open when the voice finishes so the room can read the last line.
          if (state === "ended") setAir((a) => (a && a.id === fight.id ? { ...a, state: "done" } : a));
        },
        (delta) => setCaption((c) => c + delta),
        () => setMuted(true),
      );
    } catch {
      // Fall back to reading the written roast so a click always makes noise.
      speak(`${name}. ${fight.roast}`);
      setCaption(fight.roast);
      setAir({ id: fight.id, name, state: "error" });
    }
  };

  const upsert = useCallback((fight: Fight) => {
    setFights((prev) => {
      const without = prev.filter((f) => f.id !== fight.id);
      const exists = without.length !== prev.length;
      return exists ? prev.map((f) => (f.id === fight.id ? fight : f)) : [fight, ...prev];
    });
  }, []);

  const launch = useCallback((emoji: string) => {
    const id = ++flyId.current;
    setFlying((prev) => [...prev.slice(-24), { id, emoji, left: 8 + Math.random() * 84 }]);
    setTimeout(() => setFlying((prev) => prev.filter((f) => f.id !== id)), 1600);
  }, []);

  // Load the Pit, then listen for every new fight, verdict and thrown emoji.
  useEffect(() => {
    const db = supabase;
    if (!db) {
      setLoaded(true);
      return;
    }
    let cancelled = false;
    (async () => {
      const [live, seed] = await Promise.all([
        db.from("fights").select("*").eq("source", "live").order("created_at", { ascending: false }).limit(80),
        db.from("fights").select("*").eq("source", "seed").order("votes", { ascending: false }).limit(400),
      ]);
      if (cancelled) return;
      setFights([...(live.data ?? []), ...(seed.data ?? [])] as Fight[]);
      setLoaded(true);
    })();

    const me = Math.random().toString(36).slice(2);
    const channel = db
      .channel("pit", { config: { presence: { key: me } } })
      .on("postgres_changes", { event: "*", schema: "public", table: "fights" }, (payload) => {
        if (payload.new && "id" in payload.new) upsert(payload.new as Fight);
      })
      .on("broadcast", { event: "throw" }, ({ payload }) => launch(payload.emoji))
      .on("presence", { event: "sync" }, () => {
        setOnline(Math.max(1, Object.keys(channel.presenceState()).length));
      })
      .subscribe(async (status) => {
        if (status === "SUBSCRIBED") await channel.track({ at: Date.now() });
      });
    channelRef.current = channel;
    return () => {
      cancelled = true;
      db.removeChannel(channel);
    };
  }, [upsert, launch]);

  useEffect(() => {
    const t = setInterval(() => setPromptIndex((i) => (i + 1) % PROMPTS.length), 2800);
    return () => clearInterval(t);
  }, []);

  const duel = useMemo(() => fights.find((f) => f.id === duelId) ?? null, [fights, duelId]);

  const openDuel = (id: string, fresh: boolean) => {
    setDuelId(id);
    setDuelFresh(fresh);
    requestAnimationFrame(() => arenaRef.current?.scrollIntoView({ behavior: "smooth", block: "start" }));
  };

  const submitPitch = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busy) return;
    const text = pitch.trim();
    if (text.length < 4) {
      setError("Give me something to work with.");
      return;
    }
    setBusy(true);
    setError("");
    try {
      const fight = await callRoast({ action: "roast", pitch: text });
      upsert(fight);
      setPitch("");
      openDuel(fight.id, true);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const react = async (fight: Fight, kind: "fire" | "tomato") => {
    const emoji = kind === "fire" ? "🔥" : "🍅";
    launch(emoji);
    upsert({ ...fight, [kind]: fight[kind] + 1 });
    channelRef.current?.send({ type: "broadcast", event: "throw", payload: { emoji } });
    await supabase?.rpc("react", { fight_id: fight.id, kind });
  };

  // Five seconds after the wall loads, start roasting the top project on its own.
  // Any click or key press first means the visitor is driving, so stand down.
  const topId = fights.find((f) => f.source === "seed")?.id ?? null;
  useEffect(() => {
    if (!topId || autoDone.current) return;
    setAutoIn(5);
    const tick = setInterval(() => setAutoIn((n) => (n === null ? null : n - 1)), 1000);
    const cancel = () => {
      autoDone.current = true;
      setAutoIn(null);
    };
    window.addEventListener("pointerdown", cancel, { once: true });
    window.addEventListener("keydown", cancel, { once: true });
    return () => {
      clearInterval(tick);
      window.removeEventListener("pointerdown", cancel);
      window.removeEventListener("keydown", cancel);
    };
  }, [topId]);
  useEffect(() => {
    if (autoIn !== 0 || autoDone.current) return;
    const top = fights.find((f) => f.id === topId);
    if (top) roastLive(top);
    // roastLive is recreated each render; firing once on the countdown is intended
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoIn]);

  const live = fights.filter((f) => f.source === "live");
  const projects = fights.filter((f) => f.source === "seed");

  // The stage is a playlist: step to the next or previous project by votes.
  const autoPlays = useRef(0);
  const step = (dir: 1 | -1) => {
    if (!air || projects.length === 0) return;
    const i = projects.findIndex((f) => f.id === air.id);
    const next = projects[(i + dir + projects.length) % projects.length];
    if (next) roastLive(next);
  };
  // When a roast ends, roll on to the next project by itself. Capped so a tab left
  // open does not keep paying for voice sessions all night.
  useEffect(() => {
    if (!air || (air.state !== "done" && air.state !== "error")) return;
    if (autoPlays.current >= 12) return;
    const t = setTimeout(
      () => {
        autoPlays.current += 1;
        step(1);
      },
      air.state === "done" ? 2500 : 11000,
    );
    return () => clearTimeout(t);
    // step is recreated each render; re-arming on state change is what we want
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [air?.id, air?.state]);
  const list = useMemo(() => {
    let rows: Fight[];
    if (tab === "all") rows = [...projects, ...live];
    else if (tab === "live") rows = live;
    else if (tab === "projects") rows = projects;
    else rows = fights.filter((f) => f.verdict === tab);
    const q = query.trim().toLowerCase();
    if (q) rows = rows.filter((f) => `${f.project_name ?? ""} ${f.pitch}`.toLowerCase().includes(q));
    return rows.slice(0, 90);
  }, [fights, tab, query, live, projects]);

  const survived = fights.filter((f) => f.verdict === "survived").length;
  const destroyed = fights.filter((f) => f.verdict === "destroyed").length;

  return (
    <div className="page">
      <div className="flyzone" aria-hidden="true">
        {flying.map((f) => (
          <span key={f.id} className="fly" style={{ left: `${f.left}%` }}>
            {f.emoji}
          </span>
        ))}
      </div>

      <header className="top">
        <span className="brand">
          <svg viewBox="0 0 64 64" width="22" height="22" aria-hidden="true">
            <path
              fill="currentColor"
              d="M33 5c2 10.500 14 16 14 29.500a15 15 0 0 1-30 0c0-5.300 2-9.400 5.100-12.700.6 4.300 2.800 7 5.500 7.700C26.500 24 28.400 12.500 33 5z"
            />
          </svg>
          ROAST ME BACK
        </span>
        <span className="live">
          <i className="dot" /> {online} in the pit
        </span>
        <button className="ghost" type="button" onClick={() => setVoice((v) => !v)} aria-pressed={voice}>
          <i className={`dot ${voice ? "" : "off"}`} /> {voice ? "Voice on" : "Voice off"}
        </button>
      </header>

      <section className="hero">
        <h1>
          Pitch your idea.
          <br />
          <em>Get roasted.</em> Roast back.
        </h1>
        <p className="sub">
          Tap any Builder Day project and the AI roasts it out loud, live. Or pitch your own idea and try to survive
          the judge.
        </p>
        <form className="pitch" onSubmit={submitPitch}>
          <label className="sr" htmlFor="pitch">
            Your idea
          </label>
          <input
            id="pitch"
            value={pitch}
            onChange={(e) => setPitch(e.target.value)}
            placeholder={PROMPTS[promptIndex]}
            maxLength={280}
            autoComplete="off"
            disabled={busy}
          />
          <button className="primary" type="submit" disabled={busy}>
            {busy ? "Sharpening…" : "Roast me"}
          </button>
        </form>
        {error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
        {!supabase && <p className="error">Supabase is not connected yet.</p>}
        <ul className="stats">
          <li>
            <b>{live.length}</b> live duels
          </li>
          <li>
            <b>{projects.length}</b> Builder Day projects roasted
          </li>
          <li>
            <b>{survived}</b> survived
          </li>
          <li>
            <b>{destroyed}</b> destroyed
          </li>
        </ul>
      </section>

      <div ref={arenaRef}>
        {duel && (
          <Arena
            key={duel.id}
            fight={duel}
            fresh={duelFresh}
            voice={voice}
            onUpdate={upsert}
            onReact={react}
            onClose={() => setDuelId(null)}
          />
        )}
      </div>

      <section className="pit">
        <div className="pit-head">
          <h2>The Pit</h2>
          <div className="tabs" role="tablist">
            {(
              [
                ["all", "Top voted"],
                ["projects", "Builder Day projects"],
                ["live", "Live duels"],
                ["survived", "Survivors"],
                ["destroyed", "Destroyed"],
              ] as [Tab, string][]
            ).map(([id, label]) => (
              <button key={id} role="tab" aria-selected={tab === id} className="tab" type="button" onClick={() => setTab(id)}>
                {label}
              </button>
            ))}
          </div>
          <input
            className="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Find your project…"
            aria-label="Search the Pit"
          />
        </div>

        {loaded && list.length === 0 && (
          <p className="empty">
            {tab === "live" ? "No duels yet. Be the first one in the Pit." : "Nothing here yet."}
          </p>
        )}

        <div className="grid">
          {list.map((f, i) => (
            <article key={f.id} className={`card${air?.id === f.id ? " onair" : ""}`} style={{ animationDelay: `${Math.min(i, 10) * 40}ms` }}>
              {f.image_url && (
                <div className="shot">
                  <img
                    src={f.image_url}
                    alt={`Screenshot of ${f.project_name ?? "the project"}`}
                    loading="lazy"
                    decoding="async"
                    onError={(e) => ((e.currentTarget.parentElement as HTMLElement).style.display = "none")}
                  />
                </div>
              )}
              <header>
                {f.project_name ? (
                  <a href={f.project_url ?? "#"} target="_blank" rel="noreferrer" className="name">
                    {f.icon_url && (
                      <img
                        className="ico"
                        src={f.icon_url}
                        alt=""
                        width={18}
                        height={18}
                        loading="lazy"
                        onError={(e) => (e.currentTarget.style.display = "none")}
                      />
                    )}
                    {f.project_name} ↗
                  </a>
                ) : (
                  <span className="name">Anonymous builder</span>
                )}
                {f.verdict && <span className={`stamp ${f.verdict}`}>{f.verdict}</span>}
                {f.source === "seed" && <span className="votes">▲ {f.votes}</span>}
              </header>
              <p className="pitchline">“{f.pitch}”</p>
              <p className="roastline">{f.roast}</p>
              {f.comeback && <p className="comebackline">↩ {f.comeback}</p>}
              <button type="button" className="roastlive" onClick={() => (air?.id === f.id ? stopAir() : roastLive(f))}>
                <span className={`wave${air?.id === f.id && air.state === "live" && !paused ? " playing" : ""}`} aria-hidden="true">
                  <i />
                  <i />
                  <i />
                  <i />
                </span>
                {air?.id === f.id
                  ? air.state === "connecting"
                    ? "Warming up…"
                    : "Stop the roast"
                  : f.id === topId && autoIn !== null && autoIn > 0
                    ? `Roasting in ${autoIn}…`
                    : "Roast it live"}
              </button>
              <footer>
                <button type="button" className="react" onClick={() => react(f, "fire")} aria-label="AI won, throw fire">
                  🔥 <span>{f.fire}</span>
                </button>
                <button type="button" className="react" onClick={() => react(f, "tomato")} aria-label="Human won, throw tomato">
                  🍅 <span>{f.tomato}</span>
                </button>
                {!f.comeback && (
                  <button type="button" className="ghost small" onClick={() => openDuel(f.id, false)}>
                    Clap back
                  </button>
                )}
              </footer>
            </article>
          ))}
        </div>
      </section>

      {air && (
        <Stage
          key={air.id}
          fight={fights.find((f) => f.id === air.id) ?? null}
          name={air.name}
          state={air.state}
          caption={caption}
          paused={paused}
          onPause={togglePause}
          onClose={stopAir}
          onPrev={() => {
            autoPlays.current = 0;
            step(-1);
          }}
          onNext={() => {
            autoPlays.current = 0;
            step(1);
          }}
          position={`${projects.findIndex((f) => f.id === air.id) + 1} / ${projects.length}`}
          muted={muted}
          onUnmute={() => {
            voiceRef.current?.resume();
            setMuted(false);
          }}
        />
      )}

      <footer className="foot">Built in 90 minutes at Supabase Builder Day SF. Roasts are jokes about ideas, never people.</footer>
    </div>
  );
}

function Arena({
  fight,
  fresh,
  voice,
  onUpdate,
  onReact,
  onClose,
}: {
  fight: Fight;
  fresh: boolean;
  voice: boolean;
  onUpdate: (f: Fight) => void;
  onReact: (f: Fight, kind: "fire" | "tomato") => void;
  onClose: () => void;
}) {
  const { shown, done } = useTypewriter(fight.roast, fresh);
  const [comeback, setComeback] = useState("");
  const [left, setLeft] = useState(COMEBACK_SECONDS);
  const [judging, setJudging] = useState(false);
  const [error, setError] = useState("");
  const sent = useRef(false);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const timed = fresh && !fight.comeback;

  useEffect(() => {
    if (voice) speak(fight.roast);
    return () => window.speechSynthesis?.cancel();
    // speak once per fight
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fight.id]);

  const send = useCallback(
    async (text: string) => {
      if (sent.current) return;
      sent.current = true;
      setJudging(true);
      setError("");
      try {
        const updated = await callRoast({ action: "clapback", id: fight.id, comeback: text });
        onUpdate(updated);
        if (voice && updated.verdict) speak(`${updated.verdict}. ${updated.verdict_reason ?? ""}`);
      } catch (err) {
        sent.current = false;
        setError((err as Error).message);
      } finally {
        setJudging(false);
      }
    },
    [fight.id, onUpdate, voice],
  );

  useEffect(() => {
    if (done && !fight.comeback) inputRef.current?.focus();
  }, [done, fight.comeback]);

  useEffect(() => {
    if (!timed || !done || fight.comeback || judging) return;
    if (left <= 0) {
      send(comeback.trim() || "(stunned silence)");
      return;
    }
    const t = setTimeout(() => setLeft((s) => s - 1), 1000);
    return () => clearTimeout(t);
  }, [timed, done, left, fight.comeback, judging, comeback, send]);

  return (
    <section className="arena" aria-live="polite">
      <button className="close" type="button" onClick={onClose} aria-label="Close duel">
        ✕
      </button>
      <div className="bubble you">
        <span className="who">YOU</span>
        <p>{fight.project_name ? `${fight.project_name}: ${fight.pitch}` : fight.pitch}</p>
      </div>
      <div className="bubble ai">
        <span className="who">THE ROASTER</span>
        <p>
          {shown}
          {!done && <span className="caret" />}
        </p>
      </div>

      {fight.comeback && (
        <div className="bubble you back">
          <span className="who">COMEBACK</span>
          <p>{fight.comeback}</p>
        </div>
      )}

      {!fight.comeback && done && (
        <form
          className="comeback"
          onSubmit={(e) => {
            e.preventDefault();
            if (comeback.trim().length >= 2) send(comeback.trim());
          }}
        >
          {timed && (
            <div className="timer" aria-hidden="true">
              <i style={{ transform: `scaleX(${left / COMEBACK_SECONDS})` }} />
            </div>
          )}
          <label className="sr" htmlFor="comeback">
            Your comeback
          </label>
          <input
            id="comeback"
            ref={inputRef}
            value={comeback}
            onChange={(e) => setComeback(e.target.value)}
            placeholder={timed ? `One comeback. ${left}s. Make it count.` : "Defend this idea. One shot."}
            maxLength={200}
            autoComplete="off"
            disabled={judging}
          />
          <button className="primary" type="submit" disabled={judging}>
            {judging ? "Judge is thinking…" : "Clap back"}
          </button>
        </form>
      )}
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}

      {fight.verdict && (
        <div className={`verdict ${fight.verdict}`}>
          <strong>{fight.verdict}</strong>
          <p>{fight.verdict_reason}</p>
          <div className="verdict-acts">
            <span>Agree with the judge?</span>
            <button type="button" className="react" onClick={() => onReact(fight, "fire")}>
              🔥 AI won <span>{fight.fire}</span>
            </button>
            <button type="button" className="react" onClick={() => onReact(fight, "tomato")}>
              🍅 Human won <span>{fight.tomato}</span>
            </button>
          </div>
        </div>
      )}
    </section>
  );
}

function Stage({
  fight,
  name,
  state,
  caption,
  paused,
  onPause,
  muted,
  onUnmute,
  onPrev,
  onNext,
  position,
  onClose,
}: {
  fight: Fight | null;
  name: string;
  state: "connecting" | "live" | "done" | "error";
  caption: string;
  paused: boolean;
  onPause: () => void;
  muted: boolean;
  onUnmute: () => void;
  onPrev: () => void;
  onNext: () => void;
  position: string;
  onClose: () => void;
}) {
  const videoRef = useRef<HTMLVideoElement | null>(null);

  // Step through the recorded walkthrough: scroll to a screen, stop while it gets
  // roasted, then scroll to the next one when the roaster moves to its next beat.
  const [beat, setBeat] = useState(0);
  useEffect(() => {
    const v = videoRef.current;
    if (!v || !v.duration || paused || state === "connecting") {
      v?.pause();
      return;
    }
    const target = Math.min(v.duration - 0.05, (beat / 4) * v.duration);
    if (v.currentTime >= target) {
      v.pause();
      return;
    }
    v.playbackRate = 0.6;
    v.play().catch(() => {});
    const watch = setInterval(() => {
      if (v.currentTime >= target) {
        v.pause();
        clearInterval(watch);
      }
    }, 60);
    return () => clearInterval(watch);
  }, [beat, paused, state]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
      if (e.key === "ArrowRight") onNext();
      if (e.key === "ArrowLeft") onPrev();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
    // handlers are recreated each render; rebinding every render keeps them current
  });

  // Captions arrive faster than the voice speaks them, so reveal words at speaking pace.
  const [ticks, setTicks] = useState(0);
  useEffect(() => {
    if (state !== "live" || paused) return;
    const t = setInterval(() => setTicks((n) => n + 1), 100);
    return () => clearInterval(t);
  }, [state, paused]);

  const clean = caption.replace(/^\s*(alright[,.!]?\s*)?(the\s+)?project on stage:?[^.?!\n]*[.?!]?\s*/i, "");
  const words = clean.split(/\s+/).filter(Boolean);
  const shown = state === "live" ? words.slice(0, Math.floor(ticks * 0.29) + 1) : words;
  // A new beat roughly every 22 spoken words (about 7 seconds): four scroll stops per roast.
  const beatNow = Math.floor(shown.length / 22);
  useEffect(() => {
    setBeat((b) => Math.max(b, Math.min(4, beatNow)));
  }, [beatNow]);
  // Full transcript, one line per sentence, each tagged with an emoji that fits what it says.
  const sentences = (shown.join(" ").match(/[^.?!]+[.?!]+["”’]?|[^.?!]+$/g) ?? []).map((t) => t.trim()).filter(Boolean);
  const emojiFor = (text: string, i: number) => {
    const t = text.toLowerCase();
    const rules: [RegExp, string][] = [
      [/dead|die|kill|grave|funeral|bury|rip\b|corpse/, "💀"],
      [/money|market|price|invest|pay|revenue|profit|billion|dollar|fund/, "💸"],
      [/button|click|tap|press/, "👆"],
      [/design|font|color|colour|layout|ugly|pixel|ui\b|ux\b/, "🎨"],
      [/headline|copy|title|word|text|says|slogan|tagline/, "📝"],
      [/ai\b|robot|agent|model|gpt|llm/, "🤖"],
      [/loading|bug|error|crash|broken|breaks|fail/, "🧯"],
      [/game|play|score|level/, "🕹️"],
      [/nobody|no one|zero|empty|lonely|alone/, "🦗"],
      [/clown|joke|circus|laugh/, "🤡"],
      [/congrat|bold|brave|genius|innovation|revolution/, "👏"],
    ];
    for (const [re, e] of rules) if (re.test(t)) return e;
    return ["🔥", "😬", "🫠", "🌶️", "🪦"][i % 5];
  };
  const paint = (text: string) =>
    text.split(/(“[^”]*”?|"[^"]*"?)/g).map((part, i) =>
      /^[“"]/.test(part) ? (
        <mark key={i}>{part}</mark>
      ) : (
        <span key={i}>{part}</span>
      ),
    );

  // The browser mutes sound that starts without a gesture. The first click, tap or key
  // press anywhere on the page switches it on, no need to aim for the button.
  useEffect(() => {
    if (!muted) return;
    const on = () => onUnmute();
    window.addEventListener("pointerdown", on, { once: true });
    window.addEventListener("keydown", on, { once: true });
    window.addEventListener("touchend", on, { once: true });
    return () => {
      window.removeEventListener("pointerdown", on);
      window.removeEventListener("keydown", on);
      window.removeEventListener("touchend", on);
    };
  }, [muted, onUnmute]);

  const logRef = useRef<HTMLOListElement | null>(null);
  useEffect(() => {
    logRef.current?.scrollTo({ top: logRef.current.scrollHeight, behavior: "smooth" });
  }, [sentences.length]);

  return (
    <div className="stage" role="dialog" aria-modal="true" aria-label={`Roasting ${name}`}>
      <div className="stage-screen">
        {fight?.clip_url ? (
          <video ref={videoRef} src={fight.clip_url} poster={fight.image_url ?? undefined} muted playsInline />
        ) : fight?.image_url ? (
          <img src={fight.image_url} alt={`Screenshot of ${name}`} />
        ) : (
          <div className="stage-blank">{fight?.pitch}</div>
        )}
        {muted && state === "live" && (
          <button type="button" className="unmute" onClick={onUnmute}>
            Tap anywhere for sound
          </button>
        )}
      </div>

      <aside className="stage-side">
        <header>
          <span className="onair">
            <i className={`dot red${state === "live" && !paused ? "" : " off"}`} aria-hidden="true" />
            {state === "connecting" ? "Reading the app" : state === "done" ? "Roast over" : paused ? "Paused" : "Live roast"}
          </span>
          <div className="stage-ctl">
            {(state === "live" || state === "error") && (
              <button type="button" onClick={onPause}>
                {paused ? "Resume" : "Pause"}
              </button>
            )}
            <button type="button" onClick={onClose}>
              {state === "done" ? "Close" : "Stop"}
            </button>
          </div>
        </header>
        <nav className="stage-nav" aria-label="Projects">
          <button type="button" onClick={onPrev} aria-label="Previous project">
            ← Prev
          </button>
          <span className="stage-pos">
            <b>{name}</b>
            <small>{position} by votes</small>
          </span>
          <button type="button" onClick={onNext} aria-label="Next project">
            Next →
          </button>
        </nav>
        <ol className="log" ref={logRef} aria-live="polite">
          {state === "done" && <li className="said dim nextup">⏭️ Next project in a moment…</li>}
          {state === "connecting" && <li className="said dim">👀 Reading every word of it…</li>}
          {sentences.map((text, i) => (
            <li key={i} className={`said${i === sentences.length - 1 && state === "live" ? " now" : ""}`}>
              <span className="emo" aria-hidden="true">
                {emojiFor(text, i)}
              </span>
              <span>{paint(text)}</span>
            </li>
          ))}
        </ol>
      </aside>
    </div>
  );
}
