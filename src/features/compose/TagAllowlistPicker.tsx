import React, { useMemo, useState } from 'react';
import { Plus, Search } from 'lucide-react';
import {
  MANGADOT_ALLOWED_TAGS,
  MANGADOT_BASE_GENRES,
} from '../../modules/publishers/MangaDotTagMapper';
import { Badge, Chip, Input } from '../../ui';

export interface TagAllowlistPickerProps {
  selectedTags: string[];
  onChange: (nextTags: string[]) => void;
  unmappedTags?: string[];
}

export const TagAllowlistPicker: React.FC<TagAllowlistPickerProps> = ({
  selectedTags,
  onChange,
  unmappedTags = [],
}) => {
  const [filter, setFilter] = useState('');

  const selectedSet = useMemo(() => new Set(selectedTags), [selectedTags]);

  const filteredAllowed = useMemo(() => {
    const q = filter.trim().toLowerCase();
    const list = MANGADOT_ALLOWED_TAGS.filter(
      (tag) => !selectedSet.has(tag) && (!q || tag.toLowerCase().includes(q))
    );
    return list.slice(0, 60);
  }, [filter, selectedSet]);

  const addTag = (tag: string) => {
    if (selectedSet.has(tag)) return;
    onChange([...selectedTags, tag]);
  };

  const removeTag = (tag: string) => {
    onChange(selectedTags.filter((t) => t !== tag));
  };

  const applyHentaiDefaults = () => {
    const merged = Array.from(new Set([...MANGADOT_BASE_GENRES, ...selectedTags]));
    onChange(merged);
  };

  return (
    <div className="space-y-2.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-[12px] text-fg-muted">
          Selected allowlisted tags ({selectedTags.length})
        </span>
        <button
          type="button"
          onClick={applyHentaiDefaults}
          className="text-[11px] font-medium text-accent hover:underline cursor-pointer"
        >
          + Apply Adult / Hentai / Doujinshi defaults
        </button>
      </div>

      {selectedTags.length > 0 ? (
        <div className="flex flex-wrap gap-1.5 p-2 rounded border border-line bg-inset">
          {selectedTags.map((tag) => (
            <Chip key={tag} label={tag} tone="accent" onRemove={() => removeTag(tag)} />
          ))}
        </div>
      ) : (
        <p className="text-[12px] text-fg-faint italic">No tags selected yet.</p>
      )}

      <div className="relative">
        <Search className="w-3.5 h-3.5 text-fg-faint absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
        <Input
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
          placeholder={`Search ${MANGADOT_ALLOWED_TAGS.length} MangaDot allowlisted tags…`}
          aria-label="Search MangaDot allowlisted tags"
          className="pl-8"
        />
      </div>

      <div className="max-h-36 overflow-y-auto p-1.5 rounded border border-line bg-inset flex flex-wrap gap-1">
        {filteredAllowed.length === 0 ? (
          <span className="text-[11px] text-fg-faint px-1 py-0.5">
            No matching allowlisted tags found.
          </span>
        ) : (
          filteredAllowed.map((tag) => (
            <button
              key={tag}
              type="button"
              onClick={() => addTag(tag)}
              className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-panel border border-line text-[11px] text-fg-muted hover:text-fg hover:border-accent transition-colors cursor-pointer"
            >
              <Plus className="w-2.5 h-2.5" />
              <span>{tag}</span>
            </button>
          ))
        )}
      </div>

      {unmappedTags.length > 0 && (
        <div className="flex flex-wrap items-center gap-1 text-[11px] text-fg-faint">
          <span>Excluded (not on MangaDot allowlist):</span>
          {unmappedTags.slice(0, 10).map((t) => (
            <Badge key={t} tone="neutral">
              {t}
            </Badge>
          ))}
        </div>
      )}
    </div>
  );
};
