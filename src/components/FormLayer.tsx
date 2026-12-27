import type { FormFieldInfo } from '../core/forms';

interface FormLayerProps {
  fields: FormFieldInfo[];
  zoom: number;
  onSetField: (index: number, value: string | boolean) => void;
  onEditingChange: (isEditing: boolean) => void;
}

/** Real inputs over the page's form fields. The page draws the saved value; an input shows its text only while in use. */
export function FormLayer({ fields, zoom, onSetField, onEditingChange }: FormLayerProps) {
  return fields.map((field, index) => {
    if (field.readOnly || field.kind === 'button' || field.kind === 'other') return null;
    const [x0, y0, x1, y1] = field.rect;
    const height = (y1 - y0) * zoom;
    // The value is in the key of a text input so a saved or undone value replaces it, while the others keep the focus.
    const key = field.kind === 'text' ? `${index}:${field.value}` : index;
    const name = field.label || field.name || '양식 칸';
    const style = {
      left: x0 * zoom,
      top: y0 * zoom,
      width: (x1 - x0) * zoom,
      height,
      fontSize: Math.min(field.multiline ? 12 * zoom : height * 0.68, 14 * zoom),
    };
    const editing = {
      'aria-label': name,
      onFocus: () => onEditingChange(true),
      onBlur: (e: React.FocusEvent<HTMLInputElement | HTMLTextAreaElement>) => {
        onEditingChange(false);
        if (e.target.value !== field.value) onSetField(index, e.target.value);
      },
    };
    if (field.kind === 'checkbox' || field.kind === 'radio') {
      return (
        <input
          key={key}
          type={field.kind}
          className="form-field check"
          style={style}
          aria-label={name}
          checked={Boolean(field.checked)}
          onChange={(e) => onSetField(index, e.target.checked)}
        />
      );
    }
    if (field.kind === 'choice') {
      const options = field.options ?? [];
      return (
        <select
          key={key}
          className="form-field"
          style={style}
          aria-label={name}
          value={field.value}
          onChange={(e) => onSetField(index, e.target.value)}
        >
          {!options.includes(field.value) && <option value={field.value}>{field.value}</option>}
          {options.map((option) => (
            <option key={option} value={option}>
              {option}
            </option>
          ))}
        </select>
      );
    }
    return field.multiline ? (
      <textarea key={key} className="form-field" style={style} defaultValue={field.value} {...editing} />
    ) : (
      <input
        key={key}
        type="text"
        className="form-field"
        style={style}
        defaultValue={field.value}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && !e.nativeEvent.isComposing) e.currentTarget.blur();
        }}
        {...editing}
      />
    );
  });
}
