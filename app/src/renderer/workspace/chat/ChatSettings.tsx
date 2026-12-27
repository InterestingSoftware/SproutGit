import { useEffect, useRef, useState } from 'react';
import { Check, ChevronDown } from 'lucide-react';
import type { ChatConfigOption, ChatConfigOptionValue } from '@sproutgit/types';

type SelectOption = Extract<ChatConfigOption, { kind: 'select' }>;
type OnChange = (configId: string, value: string | boolean) => void;

/** Lists longer than this get a filter box. */
const FILTER_THRESHOLD = 8;
/** Selects up to this size show every value side by side; longer ones use a native dropdown. */
const MAX_SEGMENTS = 6;

/** The on/off state of a setting that is a toggle: a boolean, or the on/off select agents send to clients without boolean support. */
function toggleState(option: ChatConfigOption): boolean | null {
  if (option.kind === 'boolean') return option.currentValue;
  const ids = option.values.map(v => v.id).sort().join();
  return ids === 'off,on' ? option.currentValue === 'on' : null;
}

function currentName(option: SelectOption): string {
  return option.values.find(v => v.id === option.currentValue)?.name ?? option.currentValue;
}

function ValueList({ option, onPick }: { option: SelectOption; onPick: (id: string) => void }) {
  const [filter, setFilter] = useState('');
  const query = filter.trim().toLowerCase();
  const matches = (v: ChatConfigOptionValue) => `${v.name} ${v.description ?? ''} ${v.group ?? ''}`.toLowerCase().includes(query);
  const values = option.values.filter(matches);
  return (
    <div data-testid={`chat-config-select-${option.id}`}>
      {option.values.length > FILTER_THRESHOLD && (
        <input
          value={filter}
          onChange={e => setFilter(e.target.value)}
          placeholder={`Find a ${option.name.toLowerCase()}…`}
          aria-label={`Find a ${option.name.toLowerCase()}`}
          autoFocus
          className="mb-1 w-full rounded-md border border-(--sg-input-border) bg-(--sg-input-bg) px-2.5 py-1.5 text-xs text-(--sg-text)"
          data-testid="input-chat-config-filter"
        />
      )}
      {values.map((v, i) => {
        const selected = v.id === option.currentValue;
        return (
          <div key={v.id}>
            {v.group && v.group !== values[i - 1]?.group && <div className="px-2 pt-2 pb-1 text-[11px] text-(--sg-text-dim)">{v.group}</div>}
            <button
              type="button"
              aria-pressed={selected}
              onClick={() => onPick(v.id)}
              className={`flex min-h-9 w-full cursor-pointer items-center gap-2 rounded-md border-none px-2 py-1 text-left text-xs text-(--sg-text) hover:bg-(--sg-surface-raised) ${selected ? 'bg-(--sg-surface-raised)' : 'bg-transparent'}`}
              data-testid="chat-config-value"
            >
              <span className="min-w-0 flex-1">
                <span className="block font-semibold wrap-anywhere">{v.name}</span>
                {v.description && <span className="block text-[11px] text-(--sg-text-dim)">{v.description}</span>}
              </span>
              {selected && <Check size={14} className="shrink-0 text-(--sg-primary)" />}
            </button>
          </div>
        );
      })}
      {values.length === 0 && <div className="px-2 py-2 text-xs text-(--sg-text-dim)">Nothing matches “{filter.trim()}”.</div>}
    </div>
  );
}

function OtherSetting({ option, onChange }: { option: ChatConfigOption; onChange: OnChange }) {
  const on = toggleState(option);
  if (on !== null) {
    return (
      <button
        type="button"
        role="switch"
        aria-checked={on}
        onClick={() => onChange(option.id, option.kind === 'boolean' ? !on : on ? 'off' : 'on')}
        className="flex w-full cursor-pointer items-center gap-2 border-none bg-transparent p-0 text-left text-xs text-(--sg-text)"
        data-testid={`chat-config-toggle-${option.id}`}
      >
        <span className="min-w-0 flex-1">
          <span className="block font-semibold">{option.name}</span>
          {option.description && <span className="block text-[11px] text-(--sg-text-dim)">{option.description}</span>}
        </span>
        <span aria-hidden className={`flex h-[18px] w-[30px] shrink-0 rounded-full p-0.5 ${on ? 'justify-end bg-(--sg-primary)' : 'justify-start bg-(--sg-text-dim)'}`}>
          <span className="size-3.5 rounded-full bg-white" />
        </span>
      </button>
    );
  }
  if (option.kind !== 'select') return null;
  return (
    <div className="space-y-1.5 text-xs text-(--sg-text)" title={option.description} data-testid={`chat-config-select-${option.id}`}>
      <div className="font-semibold">{option.name}</div>
      {option.values.length <= MAX_SEGMENTS ? (
        <div role="group" aria-label={option.name} className="flex flex-wrap rounded-md bg-(--sg-surface-raised) p-0.5">
          {option.values.map(v => {
            const selected = v.id === option.currentValue;
            return (
              <button
                key={v.id}
                type="button"
                aria-pressed={selected}
                title={v.description}
                onClick={() => onChange(option.id, v.id)}
                className={`min-h-6 flex-auto cursor-pointer rounded border-none px-1.5 text-[11px] font-semibold ${selected ? 'bg-(--sg-surface) text-(--sg-text)' : 'bg-transparent text-(--sg-text-dim) hover:text-(--sg-text)'}`}
              >
                {v.name}
              </button>
            );
          })}
        </div>
      ) : (
        <select
          aria-label={option.name}
          value={option.currentValue}
          onChange={e => onChange(option.id, e.target.value)}
          className="w-full rounded-md border border-(--sg-input-border) bg-(--sg-input-bg) px-2 py-1.5 text-xs text-(--sg-text)"
        >
          {option.values.map(v => <option key={v.id} value={v.id}>{v.name}</option>)}
        </select>
      )}
    </div>
  );
}

/** "Opus · High · Fast mode": the model plus any other setting that isn't at its default. */
function settingsLabel(model: SelectOption | undefined, others: ChatConfigOption[]): string {
  const extras = others.flatMap(option => {
    const on = toggleState(option);
    if (on !== null) return on ? [option.name] : [];
    return option.kind === 'select' && option.currentValue !== 'default' ? [currentName(option)] : [];
  });
  if (!model) return ['Settings', ...extras].join(' · ');
  return [model.currentValue === 'default' ? 'Default model' : currentName(model), ...extras].join(' · ');
}

/**
 * The settings an agent exposes over ACP (`session/set_config_option`), as two
 * menus: what runs (model, effort, speed) and what it may do (permission
 * mode). Menus are positioned against the nearest positioned ancestor, the
 * chat panel, and open upwards so they always fit inside it.
 */
export function ChatSettings({ options, onChange }: { options: ChatConfigOption[]; onChange: OnChange }) {
  const [menu, setMenu] = useState<'model' | 'mode' | null>(null);
  const rootRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!menu) return;
    const onMouseDown = (e: MouseEvent) => {
      if (!rootRef.current?.contains(e.target as Node)) setMenu(null);
    };
    const onKeyDown = (e: KeyboardEvent) => { if (e.key === 'Escape') setMenu(null); };
    document.addEventListener('mousedown', onMouseDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onMouseDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [menu]);

  const isSelect = (o: ChatConfigOption): o is SelectOption => o.kind === 'select';
  const mode = options.filter(isSelect).find(o => o.category === 'mode');
  const model = options.filter(isSelect).find(o => o.category === 'model');
  const others = options.filter(o => o !== mode && o !== model);
  const listed = menu === 'mode' ? mode : model;

  const trigger = (id: 'model' | 'mode', label: string, title: string, className: string) => (
    <button
      type="button"
      aria-expanded={menu === id}
      title={title}
      onClick={() => setMenu(m => (m === id ? null : id))}
      className={`flex min-h-7 cursor-pointer items-center gap-1 rounded-md border-none px-2 text-xs text-(--sg-text-dim) hover:bg-(--sg-surface-raised) hover:text-(--sg-text) ${menu === id ? 'bg-(--sg-surface-raised)' : 'bg-transparent'} ${className}`}
      data-testid={`btn-chat-${id}-menu`}
    >
      <span className="truncate">{label}</span>
      <ChevronDown size={12} className="shrink-0" />
    </button>
  );

  return (
    <div ref={rootRef} className="flex min-w-0 flex-1 items-center gap-0.5" data-testid="chat-config-options">
      {(model || others.length > 0) && trigger('model', settingsLabel(model, others), 'Model and speed', 'min-w-0')}
      {mode && trigger('mode', currentName(mode), mode.description ?? mode.name, 'max-w-[45%] shrink-0')}
      {menu && (
        <div
          className="absolute bottom-[58px] left-4 z-50 flex max-h-[calc(100%-70px)] w-[calc(100%-32px)] max-w-[340px] flex-col overflow-y-auto rounded-lg border border-(--sg-border) bg-(--sg-surface) p-1.5 shadow-xl"
          data-testid="chat-config-menu"
        >
          {listed && <ValueList key={listed.id} option={listed} onPick={id => { onChange(listed.id, id); setMenu(null); }} />}
          {menu === 'model' && others.length > 0 && (
            <div className={`space-y-3 px-2 py-2 ${model ? 'mt-1.5 border-t border-(--sg-border) pt-3' : ''}`}>
              {others.map(option => <OtherSetting key={option.id} option={option} onChange={onChange} />)}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
