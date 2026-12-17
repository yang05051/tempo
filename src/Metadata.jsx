import React, { useRef, useState } from 'react';
import { Button, ButtonBase, Dialog, DialogActions, DialogContent, DialogTitle } from '@mui/material';
import { Check, ChevronDown, ChevronRight, RotateCcw, Upload, X } from 'lucide-react';
import { tagFields, validateTag } from '../shared/metadata';
import { Cover, Icon } from './common';
import { coverUrl } from './tempoClient';

const categories = {
  recording: 'Recording · 45%', release: 'Album · 25%', position: 'Date and position · 15%',
  artwork: 'Cover art · 10%', extras: 'Other tags · 5%',
};

function valueOf(item, key) {
  return (key === 'date' ? item.date || item.year : item[key]) ?? '';
}

function alternatives(item, key) {
  if (item.options) return item.options[key] || [];
  // Older chats only stored the chosen value.
  const value = valueOf(item, key);
  return value ? [{ value, source: key === 'artwork' ? item.artworkSource || 'Deezer' : item.source, thumbnail: item.thumbnail }] : [];
}

function edition(item) {
  return [
    item.date || item.year,
    item.track && ('Track ' + item.track + (item.trackCount ? '/' + item.trackCount : '')),
    item.discCount > 1 && item.disc && 'Disc ' + item.disc,
    item.genre,
  ].filter(Boolean).join(' · ');
}

export function ReleaseRow({ item, first, open }) {
  return <ButtonBase className={'item release-row' + (first ? ' best' : '')} onClick={open}>
    <Cover url={item.thumbnail}/>
    <span className="lines">
      {first && <span className="recommended"><Check size={13}/> Recommended</span>}
      <b>{item.title}</b>
      <small>{[item.artist, item.album].filter(Boolean).join(' · ')}</small>
      {edition(item) && <small>{edition(item)}</small>}
      <small>{item.sources?.join(' · ') || item.source}{item.matchQuality === 'partial' && ' · Partial match'}</small>
      {item.discoveredBy && <small>Found automatically via {item.discoveredBy}</small>}
    </span>
    <span className="score">
      {item.score != null && <span aria-label={'Match score ' + item.score + ' out of 100'}>{item.score}<small>/100</small></span>}
      <ChevronRight size={16}/>
    </span>
  </ButtonBase>;
}

function ScoreDetails({ item }) {
  const scores = item.scores;
  if (!scores) return null;
  return <details className="score-details">
    <summary>How this match scored <strong>{item.score}/100</strong><ChevronDown size={16}/></summary>
    <p>Each category weighs source priority (40%), agreement (40%) and completeness (20%). Missing values don’t count as disagreement.</p>
    {Object.entries(categories).map(([key, label]) => <div className="score-line" key={key}>
      <span>{label}</span><meter min={0} max={100} value={scores.categories[key]} aria-label={label}/>
      <b>{scores.categories[key]}</b>
    </div>)}
    <p>Priority {scores.reliability} · Agreement {scores.agreement} · Completeness {scores.completeness}</p>
    {scores.uncappedScore != null && <p>Adjusted from {scores.uncappedScore} to keep a closer title or artist match ahead of this result.</p>}
    <p>Title, artist and duration help rank the recording. Scores compare results and don’t represent probabilities.</p>
  </details>;
}

function ReleaseDetails({ item }) {
  const fields = tagFields.filter(f => !['title', 'artist', 'artwork'].includes(f.key) && valueOf(item, f.key));
  return <>
    <div className="track release-summary">
      <Cover url={item.thumbnail}/>
      <div className="lines"><b>{item.title}</b><span>{item.artist}</span>
        <small>{item.sources?.join(' · ') || item.source}</small></div>
    </div>
    <ScoreDetails item={item}/>
    <dl className="tag-summary">
      {item.duration > 0 && <div><dt>Duration</dt><dd>{Math.floor(item.duration / 60)}:{String(item.duration % 60).padStart(2, '0')}</dd></div>}
      {fields.map(({ key, label }) => <div key={key}>
        <dt>{label}</dt>
        <dd>{valueOf(item, key)}{item.origins?.[key] && <small>{item.origins[key]}</small>}</dd>
      </div>)}
      <div><dt>Cover art</dt><dd>{item.artwork ? item.artworkSource || 'Deezer' : 'Unavailable'}</dd></div>
    </dl>
  </>;
}

function fieldOptions(matches, index, key) {
  const options = matches.flatMap((item, match) => alternatives(item, key).map((entry, option) =>
    ({ ...entry, match, option, id: match + '-' + option })));
  return [options.filter(o => o.match === index), options.filter(o => o.match !== index)];
}

function TagInput({ field, matches, index, value, override, change, error }) {
  const { key, label, placeholder, type } = field;
  const [local, others] = fieldOptions(matches, index, key);
  const origin = matches[index]?.origins?.[key] || local.find(o => o.value === valueOf(matches[index], key))?.source;
  const conflict = new Set(local.map(o => String(o.value).trim().toLowerCase())).size > 1;
  const selected = !override ? 'base' : override.match != null ? override.match + '-' + override.option : 'custom';
  const sourceLabel = selected === 'base' ? (origin || (index < 0 ? 'Manual' : 'Default'))
    : selected === 'custom' ? 'Custom' : alternatives(matches[override.match], key)[override.option].source;
  function pick(event) {
    const id = event.target.value;
    if (id === 'base') return change(key);
    if (id === 'custom' || id === 'clear') {
      change(key, { value: id === 'custom' ? String(value) : '' });
      event.target.closest('.tag-input').querySelector('input').focus();
      return;
    }
    const [match, option] = id.split('-').map(Number);
    change(key, { match, option });
  }
  function choices(options, other) {
    return options.map(o => <option key={o.id} value={o.id}>
      {o.source} · {o.value}{o.ambiguous && ' · Unconfirmed edition'}{other && ' — ' + editionLabel(matches[o.match])}
    </option>);
  }
  return <div className={'tag-input' + (override ? ' edited' : '')}>
    <div className="field-name">
      <label htmlFor={'tag-' + key}>{label}{key === 'title' && ' *'}</label>
      {conflict && <small>Sources differ</small>}
    </div>
    <div className="value-source">
      <input id={'tag-' + key} maxLength={1024} value={value} required={key === 'title'}
        placeholder={placeholder || 'Add ' + label.toLowerCase()} inputMode={type === 'number' ? 'numeric' : 'text'}
        aria-invalid={!!error} onChange={e => change(key, { value: e.target.value })}/>
      <div className="tag-picker">
        <span aria-hidden="true">{sourceLabel}</span>
        <select aria-label={label + ' source'} value={selected} onChange={pick}>
          <option value="base">{index < 0 ? 'Restore original' : 'Recommended · ' + (valueOf(matches[index], key) || 'Empty')}</option>
          {local.length > 0 && <optgroup label="This release">{choices(local, false)}</optgroup>}
          <option value="custom">Custom</option>
          {key !== 'title' && <option value="clear">Clear value</option>}
          {others.length > 0 && <optgroup label={index < 0 ? 'Catalog matches' : 'Other matches'}>{choices(others, true)}</optgroup>}
        </select><ChevronDown size={15}/>
      </div>
    </div>
    {error && <small role="alert">{error}</small>}
  </div>;
}

// Decode locally, then re-encode a bounded JPEG so the browser never sends
// original photo metadata or full-resolution camera files to the server.
async function prepareCover(file) {
  if (!['image/jpeg', 'image/png'].includes(file.type) || file.size > 15 * 1024 * 1024) {
    throw new Error('Choose a JPEG or PNG up to 15 MB.');
  }
  const bitmap = await createImageBitmap(file).catch(() => null);
  if (!bitmap) throw new Error('This image could not be opened.');
  const scale = Math.min(1, 1200 / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(bitmap.width * scale));
  canvas.height = Math.max(1, Math.round(bitmap.height * scale));
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  for (const quality of [0.92, 0.8, 0.65]) {
    const data = canvas.toDataURL('image/jpeg', quality);
    if (data.length <= 1398100) return data;
  }
  throw new Error('Choose a smaller image.');
}

function editionLabel(match) {
  return [match.album || match.title, match.date || match.year, match.track && 'Track ' + match.track].filter(Boolean).join(' · ');
}

function CoverPicker({ chat, index, artwork, upload, change, setReading, edited }) {
  const [error, setError] = useState('');
  const [local, others] = fieldOptions(chat.matches, index, 'artwork');
  const fileInput = useRef(null);
  async function selectFile(event) {
    const file = event.target.files[0];
    if (!file) return;
    event.target.value = '';
    setReading(true);
    setError('');
    try {
      change('artwork', undefined, await prepareCover(file));
    } catch (e) {
      setError(e.message);
    } finally {
      setReading(false);
    }
  }
  function covers(options) {
    return options.map(o => <ButtonBase key={o.id} className="cover-choice" aria-pressed={!upload && artwork === o.value}
      onClick={() => change('artwork', { match: o.match, option: o.option })}>
      <Cover url={o.thumbnail || o.value}/><span>{o.source}{o.match !== index && ' · ' + editionLabel(chat.matches[o.match])}{o.ambiguous && ' · Unconfirmed'}</span>
    </ButtonBase>);
  }
  return <div className="cover-picker">
    <div className="field-name"><b>Cover art</b>
      <input type="file" hidden ref={fileInput} accept="image/png,image/jpeg" onChange={selectFile}/>
      <div>
        {edited && <Button size="small" onClick={() => change('artwork')}>Reset</Button>}
        <Button size="small" startIcon={<Upload size={15}/>} onClick={() => fileInput.current.click()}>Upload cover</Button>
      </div>
    </div>
    <div className="cover-options">
      {upload && <div className="cover-choice" aria-pressed="true">
        <Cover url={upload === true ? coverUrl(chat) : upload}/><span>Uploaded</span>
      </div>}
      {covers(local)}
      {chat.video?.thumbnail && <ButtonBase className="cover-choice" aria-pressed={!upload && artwork === chat.video.thumbnail}
        onClick={() => change('artwork', { video: true })}>
        <Cover url={chat.video.thumbnail}/><span>Video thumbnail</span>
      </ButtonBase>}
      <ButtonBase className="cover-choice" aria-pressed={!artwork && !upload}
        onClick={() => change('artwork', { value: '' })}><Cover/><span>No cover</span></ButtonBase>
      {index < 0 && covers(others)}
    </div>
    {index >= 0 && others.length > 0 && <details><summary>Covers from other matches</summary>
      <div className="cover-options">{covers(others)}</div></details>}
    {error && <small role="alert">{error}</small>}
  </div>;
}

export function MetadataDialog({ chat, index, resume, send, busy, close }) {
  const previous = resume ? chat.previousSelection : null;
  const [editing, setEditing] = useState(index === -1 || !!previous);
  const [overrides, setOverrides] = useState(previous?.overrides || {});
  const [upload, setUpload] = useState(previous?.coverUpload);
  const [reading, setReading] = useState(false);
  const [errors, setErrors] = useState({});
  const content = useRef(null);
  const { matches, lookupId } = chat;
  const base = matches[index] || chat.details;
  const mixed = Object.entries(overrides).some(([key, o]) => o.match != null &&
    (o.match !== index || alternatives(matches[index], key)[o.option].ambiguous));
  const changed = !!upload || Object.keys(overrides).length > 0;
  const title = index === -1 ? 'Manual tags' : editing ? 'Customize metadata' : 'Release details';
  function value(key) {
    const edit = overrides[key];
    if (key === 'trackCount' || key === 'discCount') {
      const position = overrides[key.slice(0, -5)];
      if (!edit && position?.value === '') return '';
    }
    if (!edit) return valueOf(base, key);
    if (edit.video) return chat.video.thumbnail;
    if (edit.match != null) return alternatives(matches[edit.match], key)[edit.option].value;
    return edit.value;
  }
  function change(key, override, newUpload) {
    if (key === 'artwork') setUpload(newUpload);
    const next = { ...overrides };
    if (override) next[key] = override;
    else delete next[key];
    setOverrides(next);
    setErrors({});
  }
  function reset() {
    setOverrides({});
    setUpload(undefined);
    setErrors({});
  }
  function submit(event) {
    event.preventDefault();
    const invalid = {};
    for (const [key, edit] of Object.entries(overrides)) {
      if (edit.value == null) continue;
      const message = validateTag(key, edit.value.trim());
      if (message) invalid[key] = message;
    }
    for (const key of ['track', 'disc']) {
      const total = key + 'Count';
      if (!overrides[key] && !overrides[total]) continue;
      if (value(total) && !value(key)) invalid[total] = 'Enter a ' + key + ' number or clear the total.';
      if (Number(value(key)) > Number(value(total)) && value(total)) invalid[total] = 'Total must include the selected ' + key + '.';
    }
    if (Object.keys(invalid).length) {
      setErrors(invalid);
      document.getElementById('tag-' + Object.keys(invalid)[0])?.focus();
      return;
    }
    send('select', { index, lookupId, overrides, coverUpload: upload });
  }
  return <Dialog open fullWidth maxWidth="sm" onClose={close} aria-labelledby="metadata-heading">
    <DialogTitle className="modal-heading" id="metadata-heading">{title}<Icon label="Close" onClick={close}><X size={20}/></Icon></DialogTitle>
    <DialogContent ref={content} className="metadata-content">
      {!editing ? <ReleaseDetails item={base}/> : <form id="custom-tags" onSubmit={submit}>
        <p className="muted">Type in any field or choose a catalog value from its source menu.</p>
        <fieldset disabled={reading || busy}>
          <CoverPicker {...{ chat, index, upload, change, setReading }} edited={!!upload || !!overrides.artwork} artwork={value('artwork')}/>
          {tagFields.filter(f => f.type !== 'artwork').map(field => <TagInput key={field.key}
            {...{ field, matches, index, change }} value={value(field.key)} override={overrides[field.key]} error={errors[field.key]}/>)}
        </fieldset>
      </form>}
    </DialogContent>
    {mixed && <p className="edition-note" role="status">These values may come from different editions. Check the release date, track numbers and cover together.</p>}
    <DialogActions className="metadata-actions">
      {editing ? <>
        <Button disabled={!changed || busy || reading} onClick={reset} startIcon={<RotateCcw size={15}/>}>Reset all</Button>
        <Button type="submit" form="custom-tags" variant="contained" disabled={busy || reading}>{reading ? 'Reading cover…' : 'Use these tags'}</Button>
      </> : <>
        <Button disabled={busy} onClick={() => { setEditing(true); content.current.scrollTop = 0; }}>Customize metadata</Button>
        <Button disabled={busy} variant="contained" onClick={() => send('select', { index, lookupId })}>Use this match</Button>
      </>}
    </DialogActions>
  </Dialog>;
}
