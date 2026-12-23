export interface TopicRule {
  id: string;
  label: string;
  pattern: RegExp;
}

export const TOPIC_RULES: TopicRule[] = [
  {
    id: "ai-models",
    label: "AI 模型",
    pattern:
      /(?<![a-z0-9])(ai|llm|gpt|rag)(?![a-z0-9])|claude|gemini|deepseek|openai|anthropic|大模型|提示词|prompt|codex|cursor|opus|sonnet|qwen|llama|grok|token|微调|多模态/i,
  },
  {
    id: "agent-workflow",
    label: "Agent & 工作流",
    pattern:
      /agent|skills?|(?<![a-z0-9])mcp(?![a-z0-9])|workflow|工作流|n8n|dify|coze|扣子|langgraph|openclaw|subagent|多智能体|智能体|自动化流程/i,
  },
  {
    id: "dev",
    label: "编程开发",
    pattern:
      /github|开源|代码|编程|开发|python|rust|typescript|javascript|react|vue|docker|(?<![a-z0-9])(api|cli)(?![a-z0-9])|前端|后端|全栈|架构|算法|数据库|sqlite|postgres|swift|kotlin|android|(?<![a-z0-9])ios(?![a-z0-9])/i,
  },
  {
    id: "productivity",
    label: "效率工具",
    pattern:
      /工具|插件|软件|效率|notion|obsidian|raycast|(?<![a-z0-9])ppt(?![a-z0-9])|markdown|自动化|脚本|神器|桌面|浏览器|chrome/i,
  },
  {
    id: "ops-vps",
    label: "运维 / VPS",
    pattern:
      /(?<![a-z0-9])(vps|ssh|nas)(?![a-z0-9])|linux|nginx|cloudflare|代理|节点|探针|服务器|部署|域名|tunnel|内网穿透|shadowrocket|clash|sing-box/i,
  },
  {
    id: "product-biz",
    label: "产品 / 商业",
    pattern:
      /产品|商业|赚钱|变现|出海|增长|营销|创业|独立开发|saas|(?<![a-z0-9])seo(?![a-z0-9])|流量|副业|客户|运营|盈利|定价/i,
  },
  {
    id: "finance",
    label: "投资 / 金融",
    pattern:
      /投资|理财|股票|基金|保险|crypto|web3|(?<![a-z0-9])(btc|eth)(?![a-z0-9])|美股|港股|存款|买房|金融|经济|银行|港卡|汇丰|券商/i,
  },
  {
    id: "content-design",
    label: "内容 / 设计",
    pattern:
      /写作|文章|书单|设计|(?<![a-z0-9])(ui|ux)(?![a-z0-9])|视频|剪辑|摄影|播客|图文|公众号|小红书|youtube|审美|排版/i,
  },
  {
    id: "career-growth",
    label: "职场 / 成长",
    pattern:
      /职场|面试|简历|跳槽|管理|领导|思维|学习|英语|健康|健身|生活|心理|认知|沟通|阅读/i,
  },
];

export const ALL_TOPIC_LABELS = TOPIC_RULES.map((r) => r.label);

export function classifyTopics(corpus: string): string[] {
  if (!corpus) return [];
  const topics: string[] = [];
  for (const rule of TOPIC_RULES) {
    if (rule.pattern.test(corpus)) {
      topics.push(rule.label);
    }
  }
  return topics;
}

export function detectContentFlags(text: string, media: string[], links: string[]) {
  const isArticle =
    links.some((l) => l.includes("/i/article/")) || text.includes("x.com/i/article/");
  const hasVideo = media.some(
    (m) => m.includes("video_thumb") || m.includes("amplify_video") || m.endsWith(".mp4")
  );
  const hasImage = media.some(
    (m) => !m.includes("video_thumb") && !m.includes("amplify_video") && !m.endsWith(".mp4")
  );
  const hasExternalLink = links.some((l) => {
    try {
      const host = new URL(l).hostname.toLowerCase();
      return !host.includes("x.com") && !host.includes("twitter.com") && !host.includes("t.co");
    } catch {
      return false;
    }
  });
  return { isArticle, hasImage, hasVideo, hasExternalLink };
}
