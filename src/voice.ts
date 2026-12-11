// Live spoken roast over WebRTC with the OpenAI Realtime API.
// The edge function mints a short-lived token; the real key never reaches the browser.
export type VoiceSession = { stop: () => void; pause: () => void; resume: () => void };

export async function startVoice(
  token: string,
  onState: (state: "live" | "ended" | "error") => void,
  onCaption: (delta: string) => void = () => {},
): Promise<VoiceSession> {
  const pc = new RTCPeerConnection();
  const audio = new Audio();
  audio.autoplay = true;
  pc.ontrack = (e) => {
    audio.srcObject = e.streams[0];
    audio.play().catch(() => {});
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
  // The roast is one take: hang up when the voice finishes, or after 100s at most.
  const hardStop = setTimeout(() => stop(), 100000);
  events.onmessage = (e) => {
    try {
      const msg = JSON.parse(e.data);
      if (msg.type === "response.output_audio_transcript.delta" && typeof msg.delta === "string") onCaption(msg.delta);
      if (msg.type === "output_audio_buffer.stopped") stop();
      // The model finishes writing before the voice finishes speaking, so once the
      // response is done, hang up when audio packets stop arriving.
      if (msg.type === "response.done" && !watching) {
        watching = true;
        let last = -1;
        let quiet = 0;
        const poll = setInterval(async () => {
          if (stopped) return clearInterval(poll);
          let packets = 0;
          (await pc.getStats()).forEach((r) => {
            if (r.type === "inbound-rtp") packets = r.packetsReceived ?? 0;
          });
          quiet = packets === last ? quiet + 1 : 0;
          last = packets;
          if (quiet >= 3) {
            clearInterval(poll);
            stop();
          }
        }, 700);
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
