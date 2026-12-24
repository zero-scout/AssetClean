// 与服务端 CSP connect-src 共用准入名单。项目自身、Figma CDN 均不接收模型密钥。
export const BYOK_ORIGINS = [
  "https://api.openai.com",
  "https://api.deepseek.com",
  "https://generativelanguage.googleapis.com",
  "https://dashscope.aliyuncs.com",
  "https://api.siliconflow.cn",
  "https://openrouter.ai",
  "https://api.moonshot.cn",
  "https://open.bigmodel.cn",
  "https://ark.cn-beijing.volces.com",
  "http://127.0.0.1:11434",
  "http://localhost:11434",
] as const;
