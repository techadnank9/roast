// Live spoken roast over WebRTC with the OpenAI Realtime API.
// The edge function mints a short-lived token; the real key never reaches the browser.
export type VoiceSession = { stop: () => void; pause: () => void; resume: () => void };

export async function startVoice(
  token: string,
  onState: (state: "live" | "ended" | "error") => void,
  onCaption: (delta: string) => void = () => {},
  onBlocked: () => void = () => {},
): Promise<VoiceSession> {
  const pc = new RTCPeerConnection();
  const audio = new Audio();
  audio.autoplay = true;
  pc.ontrack = (e) => {
    audio.srcObject = e.streams[0];
    // Browsers mute audio that starts without a click; tell the UI so it can offer a tap.
    audio.play().catch(() => onBlocked());
  };

  // Listen only: the AI roasts, nobody needs to grant a microphone.
  pc.addTransceiver("audio", { direction: "recvonly" });

  const events = pc.createDataChannel("oai-events");
  events.onopen = () => {
    events.send(JSON.stringify({ type: "response.create" }));
    onState("live");
  };

  let stopped = false;
  let watching = false;
  let startedAt = 0;
  let spoken = "";
  // The roast is one take: hang up when the voice finishes, or after 100s at most.
  const hardStop = setTimeout(() => stop(), 100000);
  events.onmessage = (e) => {
    try {
      const msg = JSON.parse(e.data);
      if (msg.type === "response.output_audio_transcript.delta" && typeof msg.delta === "string") onCaption(msg.delta);
      if (msg.type === "output_audio_buffer.stopped") stop();
      if (msg.type === "output_audio_buffer.started" && !startedAt) startedAt = Date.now();
      if (msg.type === "response.output_audio_transcript.delta" && typeof msg.delta === "string") spoken += msg.delta;
      // The model finishes writing before the voice finishes speaking, and the stream
      // keeps sending silence afterwards, so time the hang-up from how much was said.
      if (msg.type === "response.done" && !watching) {
        watching = true;
        const words = spoken.trim().split(/\s+/).length;
        const endsAt = (startedAt || Date.now()) + words * 370 + 2500;
        setTimeout(() => stop(), Math.max(1500, endsAt - Date.now()));
      }
    } catch {
      // ignore non-JSON frames
    }
  };
  function stop() {
    if (stopped) return;
    stopped = true;
    clearTimeout(hardStop);
    audio.pause();
    audio.srcObject = null;
    pc.close();
    onState("ended");
  }
  pc.onconnectionstatechange = () => {
    if (pc.connectionState === "failed" || pc.connectionState === "disconnected") stop();
  };

  try {
    const offer = await pc.createOffer();
    await pc.setLocalDescription(offer);
    const res = await fetch("https://api.openai.com/v1/realtime/calls", {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/sdp" },
      body: offer.sdp,
    });
    if (!res.ok) throw new Error(`realtime ${res.status}`);
    await pc.setRemoteDescription({ type: "answer", sdp: await res.text() });
  } catch (err) {
    clearTimeout(hardStop);
    pc.close();
    stopped = true;
    onState("error");
    throw err;
  }
  return {
    stop,
    pause: () => audio.pause(),
    resume: () => {
      audio.play().catch(() => {});
    },
  };
}
