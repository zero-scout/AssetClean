// Bounded, local counters. Do not keep prompts, replies, entity names, images,
// session URLs, raw tool arguments, game geometry or external identifiers.
export function createGameReview() {
  const stats = {
    calls: 0,
    turns: 0,
    endedWithoutTools: 0,
    activeMs: 0,
    inputTokens: 0,
    cachedInputTokens: 0,
    outputTokens: 0,
    nonCached: 0,
    invalidPlayInputs: 0,
    rejectedDurations: 0,
    stalePlayInputs: 0,
    nonPreviewErrors: 0,
    previewRejections: 0,
    retries: 0,
    interruptions: 0,
    userSteers: 0,
    invalidBatches: 0,
    invalidItems: 0,
    previews: 0,
    patchPreviews: 0,
    patchCommits: 0,
    repeatedEdits: 0,
    groupEdits: 0,
    maxGroupSize: 0,
    savesVerified: 0,
    saveErrors: 0,
    views: 0,
    deviceViews: 0,
    possibleHudConflicts: 0,
    blockedCenters: 0,
    partialOcclusions: 0,
    playInputs: 0,
    stepped: 0,
    capturedWithState: 0,
    missedCaptures: 0,
    wonRuns: 0,
    automaticChecks: 0,
    reusedChecks: 0,
    checkWins: 0,
    routeReplays: 0,
    routeDifferences: 0,
    largestText: 0,
    largeReplies: 0,
    totalInputText: 0,
    measuredInputReplies: 0,
    contextReads: 0,
    scopedReads: 0,
    staleWrites: 0,
    htmlAudits: 0,
    webExports: 0,
    externalPlays: 0,
    externalInputs: 0,
    externalMs: 0,
    screenChecks: 0,
    blankScreens: 0,
    noDrawScreens: 0,
    runtimeErrors: 0,
    inconclusiveChecks: 0,
    layoutWarnings: 0,
    customTouchChecks: 0,
  };
  let seenWin = false,
    atStart = 0;
  function observe(type, data) {
    if (type === "turn-start") atStart = stats.calls;
    if (type === "turn-end") {
      stats.turns++;
      if (stats.calls === atStart) stats.endedWithoutTools++;
    }
    if (type === "duration" && Number.isSafeInteger(data) && data >= 0) stats.activeMs += data;
    if (type === "usage-total" && data) {
      const { inputTokens, cachedInputTokens, outputTokens } = data;
      if (
        [inputTokens, cachedInputTokens, outputTokens].every((n) => Number.isSafeInteger(n) && n >= 0) &&
        cachedInputTokens <= inputTokens
      ) {
        Object.assign(stats, {
          inputTokens,
          cachedInputTokens,
          outputTokens,
          nonCached: inputTokens - cachedInputTokens + outputTokens,
        });
      }
    }
    if (type === "feedback" && data === "steered") stats.userSteers++;
    if (type === "connection" && data === "retry") stats.retries++;
    if (type === "turn-end" && (data?.status ?? data) !== "completed") stats.interruptions++;
    if (type !== "tool-result" || !data) return;
    stats.calls++;
    const length = Number.isSafeInteger(data.textLength) && data.textLength > 0 ? data.textLength : 0;
    stats.largestText = Math.max(stats.largestText, length);
    if (length >= 12000) stats.largeReplies++;
    if (data.preview) stats.previews++;
    if (data.status !== "completed" || data.error) {
      if (data.preview) stats.previewRejections++;
      else stats.nonPreviewErrors++;
      if (data.issueCode === "invalid_scene_actions") {
        stats.invalidBatches++;
        if (Number.isSafeInteger(data.failedCount)) stats.invalidItems += data.failedCount;
      }
      if (data.issueCode === "stale_scene") stats.staleWrites++;
      if (data.tool === "play_web_game" && data.issueCode === "invalid_input") {
        stats.invalidPlayInputs++;
        if (data.invalidField === "/durationMs") stats.rejectedDurations++;
      }
      if (data.tool === "play_web_game" && data.issueCode === "stale_input") stats.stalePlayInputs++;
      return;
    }
    if (data.tool === "play_web_game" && data.externalClock === "paused_js") {
      if (data.externalAction === "open") stats.externalPlays++;
      if (["key", "click", "touch", "wait"].includes(data.externalAction)) {
        stats.externalInputs++;
        if (Number.isSafeInteger(data.externalAdvance) && data.externalAdvance > 0 && data.externalAdvance <= 2000)
          stats.externalMs += data.externalAdvance;
      }
    }
    if (["check_web_game", "pack_web_game"].includes(data.tool) && Array.isArray(data.startup)) {
      if (data.tool === "pack_web_game") stats.webExports++;
      stats.htmlAudits++;
      for (const row of data.startup.slice(0, 3)) {
        stats.screenChecks++;
        const flags = Array.isArray(row.flags) ? row.flags : [];
        if (flags.includes("possible_blank_frame")) stats.blankScreens++;
        if (flags.includes("no_draw_observed")) stats.noDrawScreens++;
        if (flags.includes("runtime_error")) stats.runtimeErrors++;
        if (flags.includes("inspection_inconclusive")) stats.inconclusiveChecks++;
        if (flags.some((f) => ["layout_overflow", "possible_obscured_control", "viewport_width_mismatch"].includes(f)))
          stats.layoutWarnings++;
        if (row.passThrough) stats.customTouchChecks++;
      }
    }
    if (data.repairing) {
      if (data.preview) stats.patchPreviews++;
      else stats.patchCommits++;
    }
    if (data.tool === "get_scene_state") {
      stats.contextReads++;
      if (data.scoped) stats.scopedReads++;
    }
    if (data.ops?.filter((op) => op === "update").length >= 4 && !data.preview) stats.repeatedEdits++;
    if (data.ops?.includes("group") && !data.preview) {
      stats.groupEdits++;
      if (Number.isSafeInteger(data.groupParts)) stats.maxGroupSize = Math.max(stats.maxGroupSize, data.groupParts);
    }
    if (data.evidence?.persistence === "verified" || data.evidence?.persistence === "loaded") stats.savesVerified++;
    if (data.evidence?.persistence === "failed") stats.saveErrors++;
    if (data.view) {
      stats.views++;
      if (["phone_landscape", "phone_portrait", "landscape", "portrait"].includes(data.device)) stats.deviceViews++;
    }
    if (Array.isArray(data.projections))
      for (const p of data.projections) {
        if (p.overlaps > 0) stats.possibleHudConflicts++;
        if (p.blocked) stats.blockedCenters++;
        if (p.blocked && p.clear > 0) stats.partialOcclusions++;
      }
    if (data.tool === "test_gameplay" && data.playtest) {
      if (data.playtest.reused) stats.reusedChecks++;
      else {
        stats.automaticChecks++;
        if (data.playtest.won) stats.checkWins++;
        if (data.playtest.replayed) stats.routeReplays++;
        if (data.playtest.changed) stats.routeDifferences++;
      }
    }
    let runtime;
    try {
      runtime = JSON.parse(data.evidence?.report).runtime;
    } catch {}
    if (data.ops?.includes("play")) seenWin = false;
    if (runtime?.won && !seenWin) {
      stats.wonRuns++;
      seenWin = true;
    }
    if (data.ops?.includes("input")) {
      stats.playInputs++;
      if (runtime?.clock === "step") stats.stepped++;
      if (data.captured && data.view && runtime) stats.capturedWithState++;
      if (data.requestedCapture && !data.view) stats.missedCaptures++;
      if (length) {
        stats.totalInputText += length;
        stats.measuredInputReplies++;
      }
    }
  }
  function result() {
    const hints = [];
    if (stats.invalidPlayInputs || stats.stalePlayInputs)
      hints.push("外部试玩输入被拒。按回执纠正字段，若凭据过期先观察最新画面。不要猜测操作已经生效。");
    if (stats.rejectedDurations) hints.push("单步 16 到 2000 毫秒。更长的操作分开执行，中间确认新画面。");
    if (stats.endedWithoutTools) hints.push("保留未用工具的轮次。先判断任务是否需要工具，再核对接入和工具说明。");
    if (stats.invalidBatches || stats.previewRejections)
      hints.push("检查 issues.path。先在 validateOnly 中修正。拿到 repairId 后只提交 failedActions 对应的替换动作。");
    if (stats.repeatedEdits)
      hints.push("多次 update 涉及同一模型时，用 group 和同一 pivot 调整部件。不同部件的独立修改可保留。");
    if (stats.blockedCenters || stats.possibleHudConflicts)
      hints.push("复看 get_game_view 的目标采样和控件区域。中心被挡或包围框相交都需要结合画面判断。");
    if (stats.largeReplies) hints.push("大回执优先试 filter 或 detail=brief。验证复原时对比 contentHash。");
    if (stats.playInputs > stats.stepped) hints.push("实时试玩包含思考时间。需要比较输入效果时用分步时钟。");
    if (stats.missedCaptures) hints.push("确认画面授权。已执行的输入不能为补图重复提交。");
    if (stats.staleWrites) hints.push("场景已被更改。重新读取并保留人的修改。");
    if (stats.saveErrors) hints.push("回读失败。先在网站下载工程备份，再核查浏览器存储。");
    if (stats.retries) hints.push("连接重试与工具拒绝分开统计，先检查最后一次实际回执再继续。");
    const sources = [];
    if (stats.externalPlays) sources.push(["已用 · Playwright 时钟", "https://playwright.dev/docs/clock"]);
    if (stats.webExports)
      sources.push(
        ["已用 · esbuild 打包", "https://esbuild.github.io/api/#bundle"],
        ["HTML 入口讨论", "https://github.com/evanw/esbuild/issues/31"],
      );
    if (stats.htmlAudits) {
      if (stats.blankScreens || stats.noDrawScreens)
        hints.push("先查初始化是否进入首帧绘制。两帧纯色或未观察到绘制，仍可能是过渡画面。");
      if (stats.runtimeErrors) hints.push("先核对浏览器首个异常在打包 HTML 中的位置，修复后再检查布局。");
      if (stats.customTouchChecks) hints.push("触控图标可能由全局事件处理，实际按住并检查反馈后再判断是否可用。");
      if (stats.inconclusiveChecks) hints.push("部分尺寸检查未完成，请单独重测。");
      sources.push(
        ["已用 · Playwright 设备模拟", "https://playwright.dev/docs/emulation"],
        ["已用 · Pixelmatch 帧比较", "https://github.com/mapbox/pixelmatch"],
      );
    }
    if (stats.invalidBatches || stats.previewRejections)
      sources.push(
        ["MCP 输入错误回执讨论", "https://github.com/modelcontextprotocol/typescript-sdk/issues/2879"],
        ["站内已用 · Ajv 错误字段", "https://ajv.js.org/api.html#validation-errors"],
      );
    if (stats.groupEdits || stats.repeatedEdits)
      sources.push(
        ["多对象共同变换", "https://github.com/mrdoob/three.js/issues/6336"],
        ["站内已用 · Three.js 变换矩阵", "https://threejs.org/docs/pages/Matrix4.html"],
      );
    if (stats.blockedCenters || stats.possibleHudConflicts)
      sources.push(
        ["局部遮挡讨论", "https://github.com/pmndrs/drei/issues/1129"],
        ["站内已用 · three-mesh-bvh", "https://github.com/gkjohnson/three-mesh-bvh"],
      );
    if (stats.deviceViews) sources.push(["站内已用 · html-to-image", "https://github.com/bubkoo/html-to-image"]);
    if (stats.largeReplies)
      sources.push(
        ["Codex 工具结果截断报告", "https://github.com/openai/codex/issues/14466"],
        ["浏览器快照过大讨论", "https://github.com/microsoft/playwright-mcp/issues/1233"],
      );
    return { version: 1, stats: { ...stats }, hints, sources };
  }
  function usage() {
    if (!stats.inputTokens && !stats.outputTokens) return;
    return {
      input: stats.inputTokens,
      cached: stats.cachedInputTokens,
      output: stats.outputTokens,
      ms: stats.activeMs,
      calls: stats.calls,
      turns: stats.turns,
      retries: stats.retries,
    };
  }
  function markdown() {
    const { stats: s, hints, sources } = result();
    return (
      [
        "# 游戏 Agent 工具复盘",
        "",
        "数据只覆盖本次连接。预检被拒、可能的遮挡和较长回执都是排查线索，不能直接计作模型失误。",
        "",
        "| 观察项 | 本次记录 |",
        "|---|---|",
        ...(s.turns
          ? [
              "| 任务 | 结束 " +
                s.turns +
                " 轮，其中 " +
                s.endedWithoutTools +
                " 轮未调用工具。运行时间合计 " +
                (s.activeMs / 1000).toFixed(1) +
                " 秒，含等待和重试 |",
            ]
          : []),
        ...(s.inputTokens
          ? [
              "| 模型用量 | 输入 " +
                s.inputTokens +
                "，其中缓存 " +
                s.cachedInputTokens +
                "，输出 " +
                s.outputTokens +
                "。非缓存合计 " +
                s.nonCached +
                " token，不等于账单金额 |",
            ]
          : []),
        "| 工具调用 | " + s.calls + " 次，预检外失败 " + s.nonPreviewErrors + " 次，连接重试 " + s.retries + " 次 |",
        ...(s.invalidPlayInputs || s.stalePlayInputs
          ? ["| 外部输入被拒 | 字段错误 " + s.invalidPlayInputs + " 次，凭据已失效 " + s.stalePlayInputs + " 次 |"]
          : []),
        ...(s.externalPlays
          ? [
              "| 外部试玩 | 启动 " +
                s.externalPlays +
                " 次，输入或等待 " +
                s.externalInputs +
                " 次，主动推进 " +
                s.externalMs +
                " 毫秒，不含初始化 |",
            ]
          : []),
        ...(s.webExports ? ["| 外部打包 | 完成并回读 " + s.webExports + " 次，同一内容复用同一产物 |"] : []),
        ...(s.htmlAudits
          ? [
              "| 外部 HTML | 检查 " +
                s.htmlAudits +
                " 次，累计 " +
                s.screenChecks +
                " 个尺寸样本，未完成 " +
                s.inconclusiveChecks +
                " 个 |",
              "| 启动信号 | 疑似空白 " +
                s.blankScreens +
                " 个，未观察到绘制 " +
                s.noDrawScreens +
                " 个，遇到运行错误 " +
                s.runtimeErrors +
                " 个，布局提示 " +
                s.layoutWarnings +
                " 个 |",
            ]
          : []),
        "| 批量校验 | 预检 " +
          s.previews +
          " 次，拒绝 " +
          s.previewRejections +
          " 次，局部重提后通过预检 " +
          s.patchPreviews +
          " 次、正式提交 " +
          s.patchCommits +
          " 次 |",
        "| 组合建模 | 组操作 " +
          s.groupEdits +
          " 次，显式选择最多 " +
          s.maxGroupSize +
          " 个部件，单批含 4 个以上独立更新 " +
          s.repeatedEdits +
          " 次 |",
        "| 视觉核对 | 取景 " +
          s.views +
          " 次，手机模拟 " +
          s.deviceViews +
          " 次。控件可能相交 " +
          s.possibleHudConflicts +
          " 处，中心被挡 " +
          s.blockedCenters +
          " 处，其中其他采样点仍可见 " +
          s.partialOcclusions +
          " 处 |",
        ...(s.automaticChecks || s.reusedChecks
          ? [
              "| 自动试玩 | 实跑 " +
                s.automaticChecks +
                " 次，通关 " +
                s.checkWins +
                " 次，同路线复测 " +
                s.routeReplays +
                " 次，状态变化 " +
                s.routeDifferences +
                " 次，复用结果 " +
                s.reusedChecks +
                " 次 |",
            ]
          : []),
        "| 试玩 | 输入 " +
          s.playInputs +
          " 次，分步 " +
          s.stepped +
          " 次，同次取得画面和状态 " +
          s.capturedWithState +
          " 次，记录到通关 " +
          s.wonRuns +
          " 局 |",
        "| 回执大小 | 最长 " +
          (s.largestText || "未测") +
          " 字符，超过或等于 12,000 字符 " +
          s.largeReplies +
          " 次。定向读取 " +
          s.scopedReads +
          "/" +
          s.contextReads +
          " 次 |",
        "| 存档与反馈 | 回读或加载已确认的回执 " +
          s.savesVerified +
          " 条，未通过 " +
          s.saveErrors +
          " 条，用户中途反馈 " +
          s.userSteers +
          " 次 |",
        "",
        "## 后续排查",
        "",
        ...(hints.length ? hints.map((h) => "- " + h) : ["当前计数没有触发额外提示。仍需根据实际游戏目标判断完成度。"]),
        "",
        ...(sources.length
          ? ["## 对应开源工具与社区讨论", "", ...sources.map(([title, link]) => "- [" + title + "](" + link + ")"), ""]
          : []),
        "本报告只保留统计。工具指引可通过 get_game_guidance 的 recovery 主题读取。",
      ].join("\n") + "\n"
    );
  }
  return { observe, result, markdown, usage };
}
