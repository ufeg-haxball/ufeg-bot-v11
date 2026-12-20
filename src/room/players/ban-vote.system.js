const { randomUUID } = require("node:crypto");
const defaults = require("../../../config/rules/ban-vote.config");
const { t } = require("../../i18n");
const { getPlayerDisplayName } = require('./player-display-name');
const { hashBanConnection } = require('./ban-connection');

const teamId = (player) => typeof player?.team === "object" ? player.team.id : player?.team;

function createBanVoteSystem({ getRoom, sessions, getCurrentMapType, timedBans, isWaiting = () => false,
  now = Date.now, scheduleTimeout = setTimeout, cancelTimeout = clearTimeout, config = {} } = {}) {
  const settings = { ...defaults, ...config };
  const votes = new Map();
  const participation = new Map();
  let trackingMatch = false;
  let matchGeneration = 0;
  let paused = false;
  let queue = Promise.resolve();
  let disposed = false;
  const players = () => getRoom()?.players ?? getRoom()?.getPlayerList?.() ?? [];
  const playerById = (id) => getRoom()?.getPlayer?.(id) ?? players().find((player) => player.id === id);

  function enqueue(task) {
    const result = queue.then(task);
    queue = result.catch(() => {});
    return result;
  }

  function announce(key, params, color = 0x8a2be2, style = "bold") {
    for (const player of players()) require('../../i18n/message-theme').sendTranslated(
      getRoom(), sessions.get(player.id)?.language || 'en', key, params, player.id,
      { color, style: 'normal', sound: 1 });
  }

  function close(vote) {
    if (votes.get(vote.uid) !== vote) return false;
    if (vote.expiryTimer != null) cancelTimeout(vote.expiryTimer);
    if (vote.retryTimer != null) cancelTimeout(vote.retryTimer);
    votes.delete(vote.uid);
    return true;
  }

  function expire(vote) {
    if (close(vote) && !disposed) announce("voteBan.expired", { name: vote.name }, 0xf1c40f);
  }

  function progress(vote) {
    const percent = Math.min(100, Math.floor(vote.voters.size / settings.requiredVotes * 100));
    const filled = Math.min(settings.barLength, Math.round(percent / 100 * settings.barLength));
    const remaining = Math.max(0, Math.ceil((vote.expiresAt - now()) / 1000));
    announce("voteBan.progress", {
      id: vote.targetId, name: vote.name, percent,
      filled: Math.min(16, Math.round(percent / 100 * 16)),
      remaining: `${Math.floor(remaining / 60)}:${String(remaining % 60).padStart(2, '0')}`,
      remainingSeconds: remaining,
      bar: "▰".repeat(filled) + "▱".repeat(settings.barLength - filled),
      minutes: Math.ceil(remaining / 60),
    }, 0xd49550, "normal");
  }

  async function resolve(vote) {
    if (disposed || votes.get(vote.uid) !== vote) return;
    if (vote.expiresAt <= now()) { expire(vote); return; }
    vote.status = "resolving";
    if (vote.expiryTimer != null) cancelTimeout(vote.expiryTimer);
    vote.createdAt ??= now();
    vote.banTime ??= vote.createdAt + settings.banDurationMs;
    vote.reportContext ??= { language: sessions.get(vote.targetId)?.language ?? vote.language,
      actorType: 'system', source: 'vote' };
    try {
      const result = await timedBans.banUser({
        uid: vote.uid, auth: vote.auth, name: vote.name, banTime: vote.banTime, connHash: vote.connHash,
        operationId: vote.operationId, createdAt: vote.createdAt, reportContext: vote.reportContext,
        explainBan: t("tr", "voteBan.kickReason"), explainBanKey: "voteBan.kickReason",
      });
      if (!result?.success) throw new Error("ban_failed");
      if (close(vote) && !disposed) announce("voteBan.banned", { name: vote.name, minutes: settings.banDurationMs / 60_000 }, 0xdc143c);
    } catch (error) {
      console.error("[VOTE BAN]", error?.code || "ban_failed");
      if (disposed || votes.get(vote.uid) !== vote) return;
      if (vote.expiresAt <= now()) { expire(vote); return; }
      announce("voteBan.retrying", {}, 0xf1c40f);
      vote.retryTimer = scheduleTimeout(() => {
        void enqueue(() => resolve(vote));
      }, Math.min(settings.retryMs, vote.expiresAt - now()));
      vote.retryTimer?.unref?.();
    }
  }

  async function cast(voterId, targetId, requestedSession) {
    const fail = (reason) => ({ success: false, reason });
    if (disposed || !timedBans) return fail("unavailable");
    if (!trackingMatch || getCurrentMapType() !== "match") return fail("matchOnly");
    const voter = playerById(voterId), target = playerById(targetId);
    const session = sessions.get(voterId), targetSession = sessions.get(targetId);
    if (!voter || session !== requestedSession || !session?.login || !session.uid || !session.auth) return fail("unavailable");
    if (!target || !targetSession?.login || !targetSession.uid || !targetSession.auth) return fail("targetMissing");
    if (voterId === targetId || session.uid === targetSession.uid || session.auth === targetSession.auth) return fail("self");
    if (session.afk || targetSession.afk || ![1, 2].includes(teamId(voter)) || teamId(voter) !== teamId(target)) return fail("ownTeamOnly");
    const participationRecord = participation.get(voterId);
    if (trackingMatch && (!participationRecord || participationRecord.team !== teamId(voter)
      || participationRecord.ticks < settings.newcomerPlaySeconds * 60)) return fail("playTimeRequired");

    let vote = votes.get(targetSession.uid);
    if (vote && vote.expiresAt <= now() && vote.status === "active") { expire(vote); vote = null; }
    if (vote) {
      if (vote.teamId !== teamId(target)) return fail("ownTeamOnly");
      if (vote.status !== "active") return fail("resolving");
      if (vote.voters.has(session.uid) || vote.auths.has(session.auth)) return fail("alreadyVoted");
      vote.targetId = targetId;
      vote.auth = targetSession.auth;
    } else {
      vote = { uid: targetSession.uid, auth: targetSession.auth,
        name: getPlayerDisplayName(target, targetSession),
        language: targetSession.language,
        targetId, teamId: teamId(target), voters: new Set(), auths: new Set(),
        expiresAt: now() + settings.voteDurationMs, status: "active", operationId: `ban-vote:${randomUUID()}`,
        expiryTimer: null, retryTimer: null };
      votes.set(vote.uid, vote);
      vote.expiryTimer = scheduleTimeout(() => expire(vote), settings.voteDurationMs);
      vote.expiryTimer?.unref?.();
    }
    vote.voters.add(session.uid);
    vote.connHash = hashBanConnection(target.conn ?? targetSession.conn) ?? vote.connHash;
    vote.auths.add(session.auth);
    progress(vote);
    if (vote.voters.size >= settings.requiredVotes) await resolve(vote);
    return { success: true };
  }

  return {
    replacePlayer(oldId, newId) {
      const { replaceMapKey } = require('./player-transfer');
      replaceMapKey(participation, oldId, newId);
      for (const vote of votes.values()) if (vote.targetId === oldId) {
        vote.targetId = newId;
        vote.auth = sessions.get(newId)?.auth ?? vote.auth;
      }
    },
    handleGameStart() {
      matchGeneration++;
      participation.clear();
      paused = false;
      trackingMatch = getCurrentMapType() === "match";
      if (trackingMatch) for (const player of players()) {
        if ([1, 2].includes(teamId(player))) participation.set(player.id,
          { team: teamId(player), ticks: settings.newcomerPlaySeconds * 60 });
      }
    },
    handleGameStop() {
      matchGeneration++;
      trackingMatch = false;
      participation.clear();
      for (const vote of [...votes.values()]) close(vote);
    },
    handleGamePauseChange(value) { paused = Boolean(value); },
    handlePlayerTeamChange(id, team) {
      if (!trackingMatch) return;
      id = typeof id === "object" ? id.id : id;
      team = typeof team === "object" ? team.id : team;
      if (participation.get(id)?.team === team) return;
      participation.delete(id);
      if ([1, 2].includes(team)) participation.set(id, { team, ticks: 0 });
    },
    handlePlayerLeave(player) { participation.delete(typeof player === "object" ? player.id : player); },
    handleGameTick() {
      if (!trackingMatch || getCurrentMapType() !== "match" || paused
        || getRoom()?.gameState?.pauseGameTickCounter > 0) return;
      for (const player of players()) {
        const team = teamId(player);
        if (![1, 2].includes(team)) { participation.delete(player.id); continue; }
        if (participation.get(player.id)?.team !== team) participation.set(player.id, { team, ticks: 0 });
        const record = participation.get(player.id);
        if (!isWaiting(player.id) && !sessions.get(player.id)?.afk) {
          record.ticks = Math.min(settings.newcomerPlaySeconds * 60, record.ticks + 1);
        }
      }
    },
    castVote(voterId, targetId) {
      const session = sessions.get(voterId);
      const generation = matchGeneration;
      return enqueue(() => generation === matchGeneration
        ? cast(voterId, targetId, session) : { success: false, reason: 'matchOnly' });
    },
    getVote(uid) {
      const vote = votes.get(uid);
      return vote ? { count: vote.voters.size, expiresAt: vote.expiresAt, status: vote.status } : null;
    },
    finalize() {
      disposed = true;
      participation.clear();
      for (const vote of [...votes.values()]) close(vote);
    },
  };
}

module.exports = { createBanVoteSystem };
