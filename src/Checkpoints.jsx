import React, { useState } from 'react';
import { Button, ButtonBase, Menu, MenuItem } from '@mui/material';
import { Disc3, History, ListVideo, RotateCcw, Search, SlidersHorizontal, Tags } from 'lucide-react';
import { checkpoints, keepsAudio } from '../shared/checkpoints.js';
import { Icon, Modal } from './common';

const steps = {
  search:  { label: 'Song search', icon: Search, value: c => c.query },
  video:   { label: 'Video selection', icon: ListVideo, value: c => c.video.title },
  bitrate: { label: 'MP3 bitrate', icon: SlidersHorizontal, value: c => c.bitrate + ' kbps' },
  details: { label: 'Song details', icon: Tags, value: c => [c.details.title, c.details.artist].filter(Boolean).join(' · ') },
  release: { label: 'Release selection', icon: Disc3, value: c => c.selected.album || c.selected.title },
};

function consequence(chat, point) {
  if (keepsAudio(point)) {
    if (point === 'release' && chat.previousSelection) {
      return 'You can review your previous tag choices and cover. Tempo will keep the audio and remove the current tagged download.';
    }
    if (chat.state === 'converting') return 'Audio conversion will continue. Later tag choices will be cleared.';
    if (!chat.selected) return 'The album search will be cleared. Your converted audio will be kept.';
    return 'The tagged MP3 and its artwork will be removed. Your converted audio will be kept for new tags.';
  }
  if (['converting', 'converted', 'tagging', 'ready'].includes(chat.state)) {
    return 'All later choices and audio files for this chat will be removed from the server. Any processing will stop.';
  }
  if (chat.state === 'searching') return 'This will stop the current search and let you edit the song title.';
  return point === 'search' ? 'This will clear the results and let you edit your search.' : 'Later choices in this chat will be cleared.';
}

function RevertDialog({ chat, point, close, send, busy }) {
  async function confirm() {
    if (await send('revert', { checkpoint: point, revision: chat.revision })) close();
  }
  return <Modal title={'Revert to ' + steps[point].label + '?'} close={close}>
    <p className="revert-copy">{consequence(chat, point)}</p>
    <div className="buttons">
      <Button onClick={close} autoFocus disabled={busy}>Cancel</Button>
      <Button variant="contained" startIcon={<RotateCcw size={16}/>} disabled={busy} onClick={confirm}>
        {busy ? 'Reverting…' : 'Revert'}
      </Button>
    </div>
  </Modal>;
}

export function Checkpoints({ chat, send, busy }) {
  const [anchor, setAnchor] = useState(null);
  const [point, setPoint] = useState(null);
  const points = checkpoints(chat);
  if (!points.length) return null;
  return <>
    <ButtonBase className="checkpoint-btn" aria-label="Revert..." aria-haspopup="menu" aria-expanded={!!anchor}
      onClick={event => setAnchor(event.currentTarget)}>
      <History size={18}/><span>Revert...</span>
    </ButtonBase>
    <Menu open={!!anchor} anchorEl={anchor} onClose={() => setAnchor(null)}
      anchorOrigin={{ horizontal: 'right', vertical: 'bottom' }}
      transformOrigin={{ horizontal: 'right', vertical: 'top' }}
      slotProps={{ list: { 'aria-label': 'Revert to an earlier step' } }}>
      <li className="checkpoint-heading" role="presentation">Return to an earlier step</li>
      {points.map(key => {
        const { icon: Symbol, label, value } = steps[key];
        return <MenuItem key={key} className="checkpoint-item" disabled={busy} onClick={() => { setAnchor(null); setPoint(key); }}>
          <Symbol size={19}/>
          <span className="lines"><b>{label}</b><small>{value(chat)}</small></span>
        </MenuItem>;
      })}
    </Menu>
    {points.includes(point) && <RevertDialog {...{ chat, send, busy, point }} close={() => setPoint(null)}/>}
  </>;
}

export function RevertButton({ point, chat, send, busy }) {
  const [open, setOpen] = useState(false);
  return <>
    <Icon className="rewind" label={'Revert to ' + steps[point].label} onClick={() => setOpen(true)}>
      <RotateCcw size={16}/>
    </Icon>
    {open && <RevertDialog {...{ point, chat, send, busy }} close={() => setOpen(false)}/>}
  </>;
}
