import type { ClassRow, PreparedVersion } from './class-book';
import { EvidenceValidationError, resolveEvidence } from './evidence';

export type LessonSource = Pick<ClassRow, 'stem' | 'material' | 'images'>;

export function validLessonRegion(region: PreparedVersion['region']): region is NonNullable<PreparedVersion['region']> {
    return !!region && Object.values(region).every(value => Number.isFinite(value) && value >= 0 && value <= 1) &&
        region.width > 0 && region.height > 0 && region.x + region.width <= 1.00001 && region.y + region.height <= 1.00001;
}

export function lessonBlocks(source: LessonSource) {
    const blocks = (value: string, prefix: string) => value.split(/\r?\n+/u).map(text => text.trim()).filter(Boolean)
        .map((text, index) => ({ id: prefix + (index + 1), text }));
    return [...blocks(source.material, 'M'), ...blocks(source.stem, 'S')];
}

export function variantFigureIndices(version: PreparedVersion): number[] {
    const indices = version.questionImageIndices ?? [];
    return [...new Set(version.evidenceKind === 'image' && version.imageIndex !== undefined ? [...indices, version.imageIndex] : indices)];
}

export function checkLessonEvidence(source: LessonSource, version: PreparedVersion) {
    if (version.kind === 'variant' && variantFigureIndices(version).some(index => !source.images[index])) {
        throw new EvidenceValidationError('变式引用的题图不存在，请核对题图编号。');
    }
    if (version.evidenceKind === 'image') {
        const index = version.imageIndex;
        if (index === undefined || !source.images[index] || !validLessonRegion(version.region)) {
            throw new EvidenceValidationError('图表区域缺失或超出原图，请核对图号与标注。');
        }
        if (!version.evidence.trim()) throw new EvidenceValidationError('请说明该区域提供了什么依据。');
        return version;
    }
    const quote = (version.evidenceKind === 'rule' ? version.condition ?? '' : version.evidence).trim();
    if (!version.evidence.trim() || !quote) throw new EvidenceValidationError(
        version.evidenceKind === 'rule' ? '请填写用到的规律和可在题面定位的已知条件。' : '请填写可在原文定位的依据。');
    const context = version.kind === 'variant' ? { ...source, stem: version.question, material: version.material ?? '' } : source;
    const blocks = lessonBlocks(context);
    const candidates = version.evidenceBlock ? blocks.filter(block => block.id === version.evidenceBlock) : blocks;
    const matches = candidates.flatMap(block => {
        try { return [resolveEvidence([block], { blockId: block.id, quote })]; }
        catch (error) { if (error instanceof EvidenceValidationError) return []; throw error; }
    });
    if (matches.length !== 1) throw new EvidenceValidationError('依据未能唯一定位，请核对原句和段落编号。');
    const match = matches[0];
    const block = blocks.find(candidate => candidate.id === match.blockId)!;
    if (block.text.indexOf(match.quote) !== block.text.lastIndexOf(match.quote)) {
        throw new EvidenceValidationError('同段多处出现该依据，请选择更完整的原句。');
    }
    return { ...version, evidenceBlock: match.blockId, ...(version.evidenceKind === 'rule' ? { condition: match.quote } : { evidence: match.quote }) };
}

export function activeLesson(row: ClassRow) {
    return row.versions.find(version => version.kind === 'lesson' && version.reviewed && version.id === row.lessonId);
}

export function recordClassTaught(row: ClassRow, recordedAt: string): ClassRow {
    return row.taught ? row : { ...row, taught: true, taughtAt: recordedAt, taughtLessonId: activeLesson(row)?.id ?? '' };
}

export function projectionQuestion(row: ClassRow, showEvidence: boolean) {
    const lesson = activeLesson(row);
    return {
        id: row.id,
        number: row.number,
        stem: row.stem,
        material: row.material,
        images: row.images,
        question: lesson?.question,
        evidence: showEvidence && lesson && !lesson.warning ? {
            kind: lesson.evidenceKind,
            text: lesson.evidence,
            condition: lesson.condition,
            block: lesson.evidenceBlock,
            imageIndex: lesson.imageIndex,
            region: lesson.region,
        } : undefined,
    };
}
