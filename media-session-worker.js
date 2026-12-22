const { parentPort } = require("node:worker_threads");
const { PlaybackStatus, SMTCMonitor } = require("@coooookies/windows-smtc-monitor");

if (!parentPort) {
  throw new Error("Windows media-session worker requires a parent port.");
}

function send(message) {
  parentPort.postMessage(message);
}

let monitor;
let refreshTimer = null;
let heartbeatTimer = null;
let currentSessionAppId = null;
let mostRecentlyUpdatedSessionAppId = null;

function publishCurrentSession() {
  refreshTimer = null;
  try {
    const sessions = monitor?.sessions || [];
    const session = sessions.find((item) => item.sourceAppId === currentSessionAppId)
      || sessions.find((item) => item.playback?.playbackStatus === PlaybackStatus.PLAYING)
      || sessions.find((item) => item.sourceAppId === mostRecentlyUpdatedSessionAppId)
      || (sessions.length === 1 ? sessions[0] : null);
    const media = session?.media;
    const title = typeof media?.title === "string" ? media.title.trim() : "";
    if (!session || !title) {
      send({ type: "state", state: null });
      return;
    }

    const position = Number(session.timeline?.position);
    const duration = Number(session.timeline?.duration);
    send({
      type: "state",
      state: {
        title,
        artist: typeof media.artist === "string" ? media.artist.trim() : "",
        album: typeof media.albumTitle === "string" ? media.albumTitle.trim() : "",
        duration: Number.isFinite(duration) && duration > 0 ? duration : 0,
        positionSeconds: Number.isFinite(position) && position > 0 ? position : 0,
        positionIsPrecise: true,
        playing: session.playback?.playbackStatus === PlaybackStatus.PLAYING,
        sourceAppId: session.sourceAppId
      }
    });
  } catch (error) {
    send({
      type: "error",
      message: error instanceof Error ? error.message : String(error)
    });
  }
}

function scheduleRefresh(sourceAppId, preferAsCurrent = false) {
  if (typeof sourceAppId === "string") {
    mostRecentlyUpdatedSessionAppId = sourceAppId;
    if (preferAsCurrent) currentSessionAppId = sourceAppId;
  }
  if (refreshTimer !== null) clearTimeout(refreshTimer);
  refreshTimer = setTimeout(publishCurrentSession, 100);
}

try {
  monitor = new SMTCMonitor();
  monitor.on("current-session-changed", (sourceAppId) => {
    scheduleRefresh(sourceAppId, true);
  });
  monitor.on("session-added", (sourceAppId, session) => {
    scheduleRefresh(sourceAppId, session?.playback?.playbackStatus === PlaybackStatus.PLAYING);
  });
  monitor.on("session-removed", (sourceAppId) => {
    if (sourceAppId === currentSessionAppId) currentSessionAppId = null;
    if (sourceAppId === mostRecentlyUpdatedSessionAppId) mostRecentlyUpdatedSessionAppId = null;
    scheduleRefresh();
  });
  monitor.on("session-media-changed", (sourceAppId) => scheduleRefresh(sourceAppId));
  monitor.on("session-playback-changed", (sourceAppId, playbackInfo) => {
    scheduleRefresh(sourceAppId, playbackInfo?.playbackStatus === PlaybackStatus.PLAYING);
  });
  monitor.on("session-timeline-changed", (sourceAppId) => scheduleRefresh(sourceAppId));
  publishCurrentSession();
} catch (error) {
  send({
    type: "error",
    message: error instanceof Error ? error.message : String(error)
  });
  monitor?.destroy();
  monitor = null;
  parentPort.close();
}

if (monitor) {
  heartbeatTimer = setInterval(() => send({ type: "heartbeat" }), 2000);
  parentPort.on("message", (message) => {
    if (message?.type !== "shutdown") return;
    if (refreshTimer !== null) clearTimeout(refreshTimer);
    if (heartbeatTimer !== null) clearInterval(heartbeatTimer);
    monitor?.destroy();
    parentPort.close();
  });
}
