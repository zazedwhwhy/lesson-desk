import { dialog, type BrowserWindow } from 'electron';
import { z } from 'zod';
import { classWorksheetLabel, studentWorksheetEntries } from '../core/class-worksheet';
import { exportClassWorksheetPpt, printClassWorksheet } from './notebook-output';
import type { ClassBookStore } from './class-book-store';

export async function classWorksheet(store: ClassBookStore, window: BrowserWindow,
    sessionId: unknown, sheetId: unknown, fileType: unknown) {
    const book = await store.read();
    const session = book.sessions.find(s => s.id === sessionId);
    const sheet = session?.worksheets?.find(s => s.id === sheetId);
    if (!session || !sheet) throw Error('未找到已核对的题单，请重新载入。');
    const format = z.enum(['pptx', 'pdf']).parse(fileType);
    const entries = studentWorksheetEntries(session, sheet.items, sheet.shortNumber);
    const target = await dialog.showSaveDialog(window, {
        defaultPath: classWorksheetLabel(sheet.shortNumber) + '.' + format, filters: [{name: format.toUpperCase(), extensions: [format]}],
    });
    if (target.canceled || !target.filePath) return null;
    if (format === 'pdf') return printClassWorksheet(entries, target.filePath);
    return exportClassWorksheetPpt(entries, target.filePath);
}
