// Types for the packages that ship none.

// plist comes with Guidepup; it reads VoiceOver's preferences (screen-readers.ts).
declare module "plist" {
  const plist: { parse(xml: string): unknown };
  export default plist;
}

// xlsx-populate writes the Excel workbook of findings (violations.ts). Only the parts the auditor uses.
declare module "xlsx-populate" {
  type CellValue = string | number | boolean | Date | null | undefined;
  type Style = Record<string, unknown>;
  interface Cell {
    value(): CellValue;
    value(value: CellValue): Cell;
    hyperlink(): string | undefined;
    hyperlink(address: string): Cell;
    style(style: Style): Cell;
    style(name: string, value: unknown): Cell;
  }
  interface Range {
    value(): CellValue[][];
    value(values: CellValue[][]): Range;
    style(style: Style): Range;
    autoFilter(): Range;
    dataValidation(rule: Record<string, unknown>): Range;
  }
  interface Row {
    height(points: number): Row;
  }
  interface Column {
    width(characters: number): Column;
  }
  interface Sheet {
    name(): string;
    name(name: string): Sheet;
    freezePanes(columns: number, rows: number): Sheet;
    column(index: number | string): Column;
    row(index: number): Row;
    cell(address: string): Cell;
    cell(row: number, column: number): Cell;
    range(address: string): Range;
    usedRange(): Range;
  }
  interface Workbook {
    sheet(nameOrIndex: string | number): Sheet;
    outputAsync(): Promise<Buffer>;
    toFileAsync(path: string): Promise<void>;
  }
  const XlsxPopulate: {
    fromBlankAsync(): Promise<Workbook>;
    fromFileAsync(path: string): Promise<Workbook>;
    fromDataAsync(data: Buffer | Uint8Array | ArrayBuffer): Promise<Workbook>;
  };
  export default XlsxPopulate;
}
