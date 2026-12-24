// Opt-in, local protocol example. No keys, network access or generated media.
export default function echo() {
  const requests = new Map();
  return {
    apiVersion: 1,
    features: { chat: true },
    allowance(userId) {
      const used = requests.get(userId) || 0;
      return { chat: { limit: 30, used, remaining: Math.max(0,30-used), resetsAt: 0 } };
    },
    async submit({ userId, operation, data, signal }) {
      signal.throwIfAborted();
      const messages = data.messages;
      const text = Array.isArray(messages) && messages.at(-1)?.content;
      const used = requests.get(userId) || 0;
      if (operation !== "chat" || used >= 30 || typeof text !== "string") throw new Error("Invalid demo request");
      requests.set(userId,used+1);
      return { reply: "Local echo (" + text.length + " characters)" };
    },
    async forget(userId) { requests.delete(userId); },
  };
}
