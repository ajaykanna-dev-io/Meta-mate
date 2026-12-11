import { createHmac } from "node:crypto";
export function iceConfiguration(userId) {
  const iceServers = [{ urls: "stun:stun.l.google.com:19302" }];
  if (process.env.TURN_URL && process.env.TURN_SECRET) {
    const username = `${Math.floor(Date.now() / 1000) + 600}:${userId}`;
    iceServers.push({
      urls: process.env.TURN_URL,
      username,
      credential: createHmac("sha1", process.env.TURN_SECRET)
        .update(username)
        .digest("base64"),
    });
  }
  return { iceServers, relayConfigured: iceServers.length > 1 };
}
