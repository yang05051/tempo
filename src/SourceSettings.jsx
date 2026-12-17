import React, { useEffect, useRef, useState } from 'react';
import { Button } from '@mui/material';
import { ArrowDown, ArrowUp, GripVertical, RotateCcw } from 'lucide-react';
import { normalizePriorities, sourceWeight } from '../shared/metadata';
import { Icon } from './common';
import { demo, sources } from './tempoClient';

const storageKey = 'tempo.sourcePriorities';

export function savedPriorities() {
  try {
    return normalizePriorities(JSON.parse(localStorage.getItem(storageKey)));
  } catch {
    return normalizePriorities();
  }
}

function SourceOrder({ group, title, order, update, configured }) {
  const dragging = useRef(null);
  const [target, setTarget] = useState(null);
  function move(from, to) {
    if (from === null || from === to) return;
    const next = order.slice();
    const [source] = next.splice(from, 1);
    next.splice(to, 0, source);
    update(next);
  }
  function finish() {
    dragging.current = null;
    setTarget(null);
  }
  return <section className="source-order">
    <h3>{title}</h3>
    <ol aria-label={title}>
      {order.map((source, i) => {
        const optional = ['Soundcharts', 'Last.fm'].includes(source);
        return <li key={source} className={target === i ? 'drop-target' : ''} draggable
          onDragStart={e => {
            dragging.current = i;
            e.dataTransfer.effectAllowed = 'move';
            e.dataTransfer.setData('text/plain', source);
          }}
          onDragOver={e => {
            if (dragging.current === null) return;
            e.preventDefault();
            setTarget(i);
          }}
          onDrop={e => { e.preventDefault(); move(dragging.current, i); finish(); }}
          onDragEnd={finish}>
          <GripVertical size={16}/>
          <span className="provider-name">{source}
            {optional && !configured?.includes(source) && <small>{demo?.optionalSource || (configured ? 'Key required' : 'Optional')}</small>}
          </span>
          <span className="weight" title="Source weight">{sourceWeight(order, source)}</span>
          {[-1, 1].map(step => <Icon key={step} size="small" disabled={!order[i + step]}
            label={'Move ' + source + ' ' + (step === 1 ? 'down' : 'up') + ' in ' + group}
            onClick={() => move(i, i + step)}>
            {step === 1 ? <ArrowDown size={16}/> : <ArrowUp size={16}/>}
          </Icon>)}
        </li>;
      })}
    </ol>
  </section>;
}

export function SourceSettings({ priorities, change }) {
  const [configured, setConfigured] = useState(null);
  useEffect(() => {
    const controller = new AbortController();
    sources(controller.signal)
      .then(sources => { if (Array.isArray(sources)) setConfigured(sources); }).catch(() => {});
    return () => controller.abort();
  }, []);
  function save(next) {
    change(next);
    localStorage.setItem(storageKey, JSON.stringify(next));
  }
  return <div className="source-settings">
    <div className="progress-title">
      <b>Metadata sources</b>
      <Button size="small" startIcon={<RotateCcw size={14}/>} onClick={() => save(normalizePriorities())}>Reset order</Button>
    </div>
    <p className="muted">Drag or use the arrows. Higher weights give a source more influence on your next search.</p>
    {['metadata', 'artwork'].map(group => <SourceOrder key={group} group={group}
      title={group === 'metadata' ? 'Song and release tags' : 'Cover art'}
      order={priorities[group]} configured={configured} update={order => save({ ...priorities, [group]: order })}/>)}
    <p className="muted">{demo?.sourceNote || 'Each source gets one vote per field. YouTube helps identify the song. Optional catalogs need server credentials.'}</p>
  </div>;
}
