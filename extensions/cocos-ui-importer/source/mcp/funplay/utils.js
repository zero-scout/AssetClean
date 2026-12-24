'use strict';

// 来自 Funplay MCP for Cocos（https://github.com/FunplayAI/funplay-cocos-mcp，提交 d32b403，MIT 许可，见同目录 LICENSE）。
// 改动见同目录 README.md。

function safeJsonParse(text, fallback = null) {
  try {
    return JSON.parse(text);
  } catch (error) {
    return fallback;
  }
}

function safeStringify(value) {
  const seen = new WeakSet();
  return JSON.stringify(
    value,
    (key, current) => {
      if (typeof current === 'object' && current !== null) {
        if (seen.has(current)) {
          return '[Circular]';
        }
        seen.add(current);
      }
      return current;
    },
    2
  );
}

module.exports = {
  safeJsonParse,
  safeStringify,
};
