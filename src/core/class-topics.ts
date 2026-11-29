import { CHINESE_CURRICULUM } from './class-topics-chinese';
import { CHEMISTRY_CURRICULUM } from './class-topics-chemistry';
import { ENGLISH_CURRICULUM } from './class-topics-english';
import type { Project } from './model';

const curriculum = {chinese:CHINESE_CURRICULUM, chemistry:CHEMISTRY_CURRICULUM, english:ENGLISH_CURRICULUM};
export function topicChoices(subject:Project['subject']):string[] {
    const grades = Object.entries(curriculum[subject]).sort(([a], [b]) => Number(b.startsWith('高')) - Number(a.startsWith('高')));
    const local = subject === 'english' ? ['作者态度判断','词义推断','应用文写作中的请求表达'] : [];
    return [...new Set([...local, ...grades.flatMap(([, chapters]) => chapters.flatMap(chapter => chapter.tags))])];
}
