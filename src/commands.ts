/**
 * commands.ts —— 命令注册
 *
 * 3 个核心命令（带快捷键）：
 * - loggerfish.prev  上一个           Ctrl+Alt+← / Cmd+Alt+←
 * - loggerfish.next  下一个           Ctrl+Alt+→ / Cmd+Alt+→
 * - loggerfish.boss  老板键（伪装/恢复） Ctrl+Alt+B / Cmd+Alt+B
 *
 * 左右键的行为取决于当前学习模式：
 * - nce2  模式：切换板块/跨课，一次输出整个板块
 * - ielts 模式：翻上一个/下一个雅思单词
 *
 * 5 个辅助命令（无快捷键，命令面板触发）：
 * - loggerfish.toggleMode 切换学习模式（新概念 ↔ 雅思词表）
 * - loggerfish.show        显示日志面板
 * - loggerfish.clear       清空日志
 * - loggerfish.reset       重置学习进度
 * - loggerfish.jump        跳转到指定课（仅 nce2 模式）
 *
 * 老板键状态：
 * - isBossMode = true 时，prev/next 无响应（必须先退出伪装模式）
 * - isBossMode 是内存状态，插件重启后默认 false
 */

import { commands, window, ExtensionContext } from 'vscode';
import {
  getLesson, getTotalLessons, loadVocab, getVocabCount,
  getVocabTopics, getTopicOfIndex,
} from './data';
import {
  getProgress, recordShown, nextSection, prevSection,
  jumpToLesson, resetProgress, getCurrentSectionType,
  toggleMode, nextWord, prevWord, setVocabIndex,
} from './progress';
import { generateContent, getSectionAllItems, formatVocabWord } from './content';
import {
  logSectionHeader, logContent, logBossMode,
  logVocabHeader, logVocabLine, logVocabCursor,
  showPanel, clearPanel, logSystem,
} from './logger';
import { SECTION_TITLES } from './types';

/** 老板键模式状态（内存，不持久化） */
let isBossMode = false;

/**
 * 输出"新概念当前板块"的全部内容到 Output 面板。
 * 流程：清空面板 → 输出板块标题 → 逐条输出所有条目 → 更新累计统计。
 */
function outputNce2Section(context: ExtensionContext, extensionPath: string): void {
  const progress = getProgress(context);
  const lesson = getLesson(progress.currentLesson, extensionPath);
  if (!lesson) return;

  const section = getCurrentSectionType(progress);
  const items = getSectionAllItems(lesson, section);
  if (items.length === 0) {
    logSystem(`lesson ${progress.currentLesson} section ${section} has no content`);
    return;
  }

  clearPanel();
  logSectionHeader(section);
  items.forEach((_, i) => {
    const content = generateContent(lesson, section, i);
    if (content) {
      logContent(content);
    }
  });

  recordShown(context, items.length);
  logSystem(`output ${items.length} items from: ${SECTION_TITLES[section]}`);
}

/**
 * 输出"雅思当前单词"到 Output 面板。
 * 每次都会输出主题标题（含章节序号/词数）和词在本章的位置，
 * 这样任意时刻都能知道自己在第几章、第几个词。
 */
function outputIeltsWord(context: ExtensionContext, extensionPath: string): void {
  const progress = getProgress(context);
  const vocab = loadVocab(extensionPath);
  const topics = getVocabTopics(extensionPath);
  const idx = progress.ieltsIndex % vocab.length;
  const word = vocab[idx];
  const topic = getTopicOfIndex(extensionPath, idx);

  clearPanel();
  logVocabHeader(topic.topic, topic.index + 1, topics.length, topic.count);
  logVocabCursor(idx - topic.start + 1, topic.count);
  formatVocabWord(word).forEach(line => logVocabLine(line));
}

/**
 * 输出当前学习模式对应的内容（按 mode 分流）。
 */
function outputCurrent(context: ExtensionContext, extensionPath: string): void {
  const progress = getProgress(context);
  if (progress.mode === 'ielts') {
    outputIeltsWord(context, extensionPath);
  } else {
    outputNce2Section(context, extensionPath);
  }
}

/**
 * 切换（上一个/下一个）并输出内容。按当前模式分流。
 * @param direction 1 = 下一个，-1 = 上一个
 */
function switchAndOutput(context: ExtensionContext, extensionPath: string, direction: 1 | -1): void {
  const progress = getProgress(context);

  if (progress.mode === 'ielts') {
    // 雅思模式：翻词
    const total = getVocabCount(extensionPath);
    if (direction === 1) {
      nextWord(context, total);
    } else {
      prevWord(context, total);
    }
    outputIeltsWord(context, extensionPath);
    return;
  }

  // 新概念模式：切板块
  const lesson = getLesson(progress.currentLesson, extensionPath);
  if (!lesson) return;

  const totalLessons = getTotalLessons(extensionPath);
  const newProgress = direction === 1
    ? nextSection(context, lesson, totalLessons)
    : prevSection(context, lesson, (n) => getLesson(n, extensionPath));

  // 跨课时提示一课标题
  if (newProgress.currentLesson !== progress.currentLesson) {
    const newLesson = getLesson(newProgress.currentLesson, extensionPath);
    const title = newLesson ? newLesson.meta.title_en : '';
    logSystem(`--- lesson ${newProgress.currentLesson}: ${title} ---`);
  }

  outputNce2Section(context, extensionPath);
}

/**
 * 雅思模式：切到上一章 / 下一章（循环）。
 * 跳到目标章节的第一个词。
 * @param direction 1 = 下一章，-1 = 上一章
 */
function switchTopicAndOutput(context: ExtensionContext, extensionPath: string, direction: 1 | -1): void {
  const progress = getProgress(context);
  if (progress.mode !== 'ielts') {
    window.showWarningMessage('LoggerFish: 章节切换仅在雅思词表模式下可用（先按命令面板切换模式）');
    return;
  }

  const topics = getVocabTopics(extensionPath);
  const current = getTopicOfIndex(extensionPath, progress.ieltsIndex);
  const targetIndex = (current.index + direction + topics.length) % topics.length;
  const target = topics[targetIndex];

  setVocabIndex(context, target.start);
  outputIeltsWord(context, extensionPath);
}

/**
 * 雅思模式：弹出章节选择器，跳到选中章节的第一个词。
 */
async function pickTopicAndOutput(context: ExtensionContext, extensionPath: string): Promise<void> {
  const progress = getProgress(context);
  if (progress.mode !== 'ielts') {
    window.showWarningMessage('LoggerFish: 选择章节仅在雅思词表模式下可用（先按命令面板切换模式）');
    return;
  }

  const topics = getVocabTopics(extensionPath);
  const current = getTopicOfIndex(extensionPath, progress.ieltsIndex);
  const vocab = loadVocab(extensionPath);

  const items = topics.map(t => ({
    label: `${t.index + 1}. ${t.topic}`,
    description: `${t.count} 词${t.index === current.index ? ' · 当前' : ''}`,
    detail: `第 ${t.index + 1} 章 / 共 ${topics.length} 章`,
    topicStart: t.start,
    topicIndex: t.index,
  }));

  const picked = await window.showQuickPick(items, {
    placeHolder: `选择雅思章节（当前第 ${current.index + 1} 章：${current.topic}）`,
    matchOnDescription: true,
  });
  if (!picked) return;

  setVocabIndex(context, picked.topicStart);
  outputIeltsWord(context, extensionPath);
  const word = vocab[picked.topicStart];
  window.setStatusBarMessage(`LoggerFish: 已切到第 ${picked.topicIndex + 1} 章《${word.topic}》`, 3000);
}

/**
 * 注册所有命令。
 * 在插件激活时调用一次。
 */
export function registerCommands(context: ExtensionContext): void {
  const extensionPath = context.extensionPath;

  /* ============================================================
   * 核心命令 1：上一个
   * ============================================================ */
  const prevCmd = commands.registerCommand('loggerfish.prev', () => {
    if (isBossMode) return;
    try {
      switchAndOutput(context, extensionPath, -1);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      logSystem(`prev failed: ${msg}`);
      window.showErrorMessage(`LoggerFish 出错: ${msg}`);
    }
  });

  /* ============================================================
   * 核心命令 2：下一个
   * ============================================================ */
  const nextCmd = commands.registerCommand('loggerfish.next', () => {
    if (isBossMode) return;
    try {
      switchAndOutput(context, extensionPath, 1);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      logSystem(`next failed: ${msg}`);
      window.showErrorMessage(`LoggerFish 出错: ${msg}`);
    }
  });

  /* ============================================================
   * 核心命令 3：老板键（伪装/恢复切换）
   * ============================================================ */
  const bossCmd = commands.registerCommand('loggerfish.boss', () => {
    try {
      if (!isBossMode) {
        isBossMode = true;
        logBossMode();
      } else {
        isBossMode = false;
        outputCurrent(context, extensionPath);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      logSystem(`boss key failed: ${msg}`);
    }
  });

  /* ============================================================
   * 辅助命令：切换学习模式（新概念 ↔ 雅思）
   * ============================================================ */
  const toggleCmd = commands.registerCommand('loggerfish.toggleMode', () => {
    if (isBossMode) return;
    const newProgress = toggleMode(context);
    clearPanel();
    outputCurrent(context, extensionPath);
    window.showInformationMessage(
      newProgress.mode === 'ielts'
        ? 'LoggerFish: 已切换到雅思词表模式（左右键翻词，P/N 切章节）'
        : 'LoggerFish: 已切换到新概念课程模式（左右键切板块）'
    );
  });

  /* ============================================================
   * 辅助命令：雅思章节切换
   * ============================================================ */
  const topicPrevCmd = commands.registerCommand('loggerfish.topicPrev', () => {
    if (isBossMode) return;
    try {
      switchTopicAndOutput(context, extensionPath, -1);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      logSystem(`topicPrev failed: ${msg}`);
      window.showErrorMessage(`LoggerFish 出错: ${msg}`);
    }
  });

  const topicNextCmd = commands.registerCommand('loggerfish.topicNext', () => {
    if (isBossMode) return;
    try {
      switchTopicAndOutput(context, extensionPath, 1);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      logSystem(`topicNext failed: ${msg}`);
      window.showErrorMessage(`LoggerFish 出错: ${msg}`);
    }
  });

  const topicCmd = commands.registerCommand('loggerfish.topic', () => {
    if (isBossMode) return;
    pickTopicAndOutput(context, extensionPath).catch((err) => {
      const msg = err instanceof Error ? err.message : String(err);
      logSystem(`topic picker failed: ${msg}`);
      window.showErrorMessage(`LoggerFish 出错: ${msg}`);
    });
  });

  /* ============================================================
   * 辅助命令：显示面板
   * ============================================================ */
  const showCmd = commands.registerCommand('loggerfish.show', () => {
    showPanel();
    if (isBossMode) {
      logSystem('boss mode active. press Ctrl+Alt+B to exit.');
    } else {
      const progress = getProgress(context);
      const hint = progress.mode === 'ielts'
        ? 'ready [ielts vocab]. Alt+Shift+[/] = prev/next word, Alt+Shift+P/N = prev/next chapter, Alt+Shift+T = pick chapter, Alt+Shift+backslash = boss'
        : 'ready [nce2 lessons]. Alt+Shift+[/] = prev/next section, Alt+Shift+backslash = boss';
      logSystem(hint);
    }
  });

  /* ============================================================
   * 辅助命令：清空日志
   * ============================================================ */
  const clearCmd = commands.registerCommand('loggerfish.clear', () => {
    clearPanel();
    logSystem('log cleared');
    window.showInformationMessage('LoggerFish: 日志已清空');
  });

  /* ============================================================
   * 辅助命令：重置进度
   * ============================================================ */
  const resetCmd = commands.registerCommand('loggerfish.reset', async () => {
    const confirm = await window.showWarningMessage(
      '确定要重置学习进度吗？将回到第 1 课。',
      '确定重置',
      '取消'
    );
    if (confirm === '确定重置') {
      isBossMode = false;
      const fresh = resetProgress(context);
      clearPanel();
      if (fresh.mode === 'ielts') {
        outputIeltsWord(context, extensionPath);
      } else {
        logSectionHeader('text');
      }
      logSystem(`progress reset to lesson ${fresh.currentLesson}`);
      window.showInformationMessage('LoggerFish: 进度已重置');
    }
  });

  /* ============================================================
   * 辅助命令：跳转到指定课（仅 nce2 模式有效）
   * ============================================================ */
  const jumpCmd = commands.registerCommand('loggerfish.jump', async () => {
    if (isBossMode) {
      window.showWarningMessage('LoggerFish: 请先退出老板键模式（Ctrl+Alt+B）');
      return;
    }
    const progress = getProgress(context);
    if (progress.mode !== 'nce2') {
      window.showWarningMessage('LoggerFish: 请先切换回新概念课程模式（LoggerFish: toggle mode）');
      return;
    }

    const total = getTotalLessons(extensionPath);
    const input = await window.showInputBox({
      prompt: `输入要跳转到的课号（1-${total}）`,
      placeHolder: '例如：25',
      validateInput: (value) => {
        const n = parseInt(value, 10);
        if (isNaN(n) || n < 1 || n > total) {
          return `请输入 1-${total} 之间的数字`;
        }
        return null;
      },
    });

    if (input) {
      const lessonNo = parseInt(input, 10);
      const lesson = getLesson(lessonNo, extensionPath);
      if (lesson) {
        jumpToLesson(context, lessonNo, lesson);
        clearPanel();
        outputNce2Section(context, extensionPath);
        window.showInformationMessage(`LoggerFish: 已跳转到第 ${lessonNo} 课《${lesson.meta.title_en}》`);
      }
    }
  });

  // 把所有命令加入订阅，插件停用时自动释放
  context.subscriptions.push(
    prevCmd, nextCmd, bossCmd, toggleCmd,
    topicPrevCmd, topicNextCmd, topicCmd,
    showCmd, clearCmd, resetCmd, jumpCmd,
  );
}
