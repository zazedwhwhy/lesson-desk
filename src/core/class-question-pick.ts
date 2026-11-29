/** Fisher-Yates 洗牌后取前 count 个 */
export function sampleItems<T>(items: T[], count: number, random: () => number = Math.random): T[] {
    const copy = [...items];
    for (let i = copy.length - 1; i > 0; i--) {
        const j = Math.floor(random() * (i + 1));
        [copy[i], copy[j]] = [copy[j], copy[i]];
    }
    return copy.slice(0, count);
}

/** 是否已出现在已有试卷中 */
function isInExam(item: { inExam?: boolean; examCount?: number }): number {
    if (typeof item.inExam === 'boolean') return item.inExam ? 1 : 0;
    return (item.examCount ?? 0) > 0 ? 1 : 0;
}

/** 优先抽练习次数少的题；同次数时优先从未进过试卷的题，仍相同时随机（先洗牌再稳定排序） */
export function pickLeastPracticed<T extends { practiceCount: number; inExam?: boolean; examCount?: number }>(items: T[], count: number, random: () => number = Math.random): T[] {
    return sampleItems(items, items.length, random)
        .sort((a, b) => a.practiceCount - b.practiceCount || isInExam(a) - isInExam(b))
        .slice(0, count);
}
