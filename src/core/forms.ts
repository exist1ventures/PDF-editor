import type * as mupdf from 'mupdf';
import type { RectTuple } from './pdfEngine';

export type FormFieldKind = 'text' | 'checkbox' | 'radio' | 'choice' | 'button' | 'other';

export interface FormFieldInfo {
  name: string;
  label: string;
  kind: FormFieldKind;
  rect: RectTuple;
  value: string;
  checked?: boolean;
  options?: string[];
  readOnly: boolean;
  multiline?: boolean;
}

function asPdfDoc(doc: mupdf.Document): mupdf.PDFDocument {
  const pdfDoc = doc.asPDF();
  if (!pdfDoc) {
    throw new Error('양식 기능은 PDF 문서에서만 사용할 수 있습니다.');
  }
  return pdfDoc;
}

function loadPdfPage(doc: mupdf.Document, pageIndex: number): mupdf.PDFPage {
  const pdfDoc = asPdfDoc(doc);
  const count = pdfDoc.countPages();
  if (!Number.isInteger(pageIndex) || pageIndex < 0 || pageIndex >= count) {
    throw new Error(`유효하지 않은 페이지 번호입니다: ${pageIndex + 1} / ${count}`);
  }
  return pdfDoc.loadPage(pageIndex);
}

function classifyWidget(widget: mupdf.PDFWidget): FormFieldKind {
  if (widget.isText()) return 'text';
  if (widget.isCheckbox()) return 'checkbox';
  if (widget.isRadioButton()) return 'radio';
  if (widget.isChoice()) return 'choice';
  if (widget.isPushButton()) return 'button';
  return 'other';
}

/** The widget's own state: a radio group shares one value, so the value says nothing about a single button. */
function isWidgetChecked(widget: mupdf.PDFWidget): boolean {
  const state = widget.getObject().get('AS');
  return state.isName() && state.asName() !== 'Off';
}

function serializeWidget(widget: mupdf.PDFWidget): FormFieldInfo {
  const kind = classifyWidget(widget);
  const bounds = (widget.hasRect() ? widget.getRect() : widget.getBounds()) as RectTuple;
  const value = widget.getValue() ?? '';
  const info: FormFieldInfo = {
    name: widget.getName() ?? '',
    label: widget.getLabel() ?? '',
    kind,
    rect: [bounds[0], bounds[1], bounds[2], bounds[3]],
    value,
    readOnly: widget.isReadOnly(),
  };

  if (kind === 'checkbox' || kind === 'radio') {
    info.checked = isWidgetChecked(widget);
  }
  if (kind === 'choice') {
    info.options = widget.getOptions(false);
  }
  if (kind === 'text') {
    info.multiline = widget.isMultiline();
  }

  return info;
}

/**
 * List interactive AcroForm fields (widgets) on a single PDF page.
 */
export function listFields(doc: mupdf.Document, pageIndex: number): FormFieldInfo[] {
  const page = loadPdfPage(doc, pageIndex);
  try {
    const widgets = page.getWidgets();
    return widgets.map((w) => serializeWidget(w));
  } finally {
    page.destroy();
  }
}

/**
 * Update a form field value (text, checkbox, radio, or choice) on a single PDF page.
 * `field` is a name, or a position in listFields() where buttons of one radio group share a name.
 * Modifies the opened PDFDocument in place so subsequent saveToBuffer() persists the edits.
 */
export function setField(
  doc: mupdf.Document,
  pageIndex: number,
  field: string | number,
  value: string | boolean,
): FormFieldInfo {
  const page = loadPdfPage(doc, pageIndex);
  try {
    const widgets = page.getWidgets();
    const target = typeof field === 'number' ? widgets[field] : widgets.find((w) => w.getName() === field);
    if (!target) {
      throw new Error(`양식 필드를 찾을 수 없습니다: ${field}`);
    }
    const fieldName = target.getName();
    if (target.isReadOnly()) {
      throw new Error(`읽기 전용 양식 필드는 수정할 수 없습니다: ${fieldName}`);
    }

    const kind = classifyWidget(target);

    if (kind === 'text') {
      target.setTextValue(String(value));
      target.update();
    } else if (kind === 'checkbox') {
      const desired =
        typeof value === 'boolean'
          ? value
          : value.trim().length > 0 &&
            value.trim().toLowerCase() !== 'off' &&
            value.trim().toLowerCase() !== 'false';
      const currentlyChecked = isWidgetChecked(target);
      if (desired !== currentlyChecked) {
        target.toggle();
        target.update();
      }
    } else if (kind === 'radio') {
      const desired =
        typeof value === 'boolean'
          ? value
          : value.trim().length > 0 && value.trim().toLowerCase() !== 'off';
      if (desired && !isWidgetChecked(target)) {
        target.toggle();
        target.update();
      }
    } else if (kind === 'choice') {
      const strVal = String(value);
      const displayOpts = target.getOptions(false);
      const exportOpts = target.getOptions(true);
      const isEditableCombo = (target.getFieldFlags() & (1 << 18)) !== 0;
      if (
        !isEditableCombo &&
        displayOpts.length > 0 &&
        !displayOpts.includes(strVal) &&
        !exportOpts.includes(strVal)
      ) {
        throw new Error(`선택 항목에 없는 값입니다 (${fieldName}): ${strVal}`);
      }
      target.setChoiceValue(strVal);
      target.update();
    } else {
      throw new Error(`지원하지 않는 양식 필드 유형입니다 (${fieldName}): ${kind}`);
    }

    return serializeWidget(target);
  } finally {
    page.destroy();
  }
}
