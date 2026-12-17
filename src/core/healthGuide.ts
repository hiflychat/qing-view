import type { RestGuidance, TimerSettings } from './types';

export const ENCOURAGEMENT_LINES: readonly string[] = [
  '你守护山川与澄澈的空气，也别忘了守护眼底的晴朗。',
  '讲台点亮别人，书桌耕耘远方，这一刻只属于你自己。',
  '生态需要休养生息，认真生活的你也是。',
  '看过千万组数据，最动人的仍是窗外的风与归家的笑脸。',
  '不必事事赶在时间前面，树有年轮，水有缓流。',
  '你是课堂上的光，也是小小身影的港湾，累了就靠一靠风。',
  '论文会慢慢写完，树苗会慢慢长大，先让眼睛晒晒晴空。',
  '研究万物循环的人最懂：留白，是为了更长久的生长。',
  '愿你看遍文献与星辰，眼眸依旧清澈如初春的溪水。',
  '育人如春雨，爱人如暖阳，此刻请把温柔留一分给自己。',
  '万千角色之外，你首先是被风与阳光偏爱的自己。',
  '大地不急于在一日开花，也不必在今天耗尽所有力气。',
  '暂别屏幕片刻，去听听风声，像大自然修复一片森林。',
  '那些伏案推敲的日夜与温柔牵手的黄昏，岁月都替你记得。',
  '好空气、清澈的水，和一双不疲惫的眼睛，同样珍贵。',
  '慢慢走几步吧，你舒展的模样，是家里与课堂最好的风景。',
  '科研是一场长跑，陪伴也是，歇一口气才能走得从容。',
  '把视线投向远方——你所热爱的世界，正温柔地回望着你。',
];

export function pickEncouragement(index = 0): { text: string; nextIndex: number } {
  const len = ENCOURAGEMENT_LINES.length;
  const safeIdx = ((Math.floor(index) % len) + len) % len;
  return {
    text: ENCOURAGEMENT_LINES[safeIdx],
    nextIndex: (safeIdx + 1) % len,
  };
}

export function computeWalkTarget(
  phase: 'eyeBreak' | 'standBreak',
  settings: TimerSettings,
): RestGuidance['walkTarget'] {
  if (phase === 'eyeBreak') {
    const minSteps = Math.max(30, Math.round(settings.eyeBreakSeconds * 1.2));
    const maxSteps = Math.max(50, Math.round(settings.eyeBreakSeconds * 1.6));
    const recommendedSteps = Math.round((minSteps + maxSteps) / 2);
    return {
      minSteps,
      maxSteps,
      recommendedSteps,
    };
  }

  const mins = settings.standBreakMinutes;
  const minSteps = mins * 70;
  const maxSteps = mins * 100;
  const recommendedSteps = mins * 80;

  return {
    minSteps,
    maxSteps,
    recommendedSteps,
  };
}

export function getRestGuidance(
  phase: 'eyeBreak' | 'standBreak',
  settings: TimerSettings,
  quoteIndex = 0,
): RestGuidance {
  const walkTarget = computeWalkTarget(phase, settings);
  const { text: encouragement } = pickEncouragement(quoteIndex);

  return {
    phase,
    tag: phase === 'standBreak' ? '远眺 · 漫步' : '20 · 20 · 20',
    encouragement,
    tokens: [
      { value: '6 米外', label: '移开屏幕' },
      { value: `${settings.eyeBreakSeconds} 秒`, label: '远眺慢眨' },
      { value: `${walkTarget.recommendedSteps} 步`, label: '起身或原地走' },
    ],
    walkTarget,
  };
}
