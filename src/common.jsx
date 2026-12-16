import React, { useState } from 'react';
import { Dialog, DialogTitle, DialogContent, IconButton, Tooltip, ButtonBase } from '@mui/material';
import { X, Disc3, ArrowUpRight } from 'lucide-react';

export const rates = [96, 128, 160, 192, 224, 256, 320];
export const downloadUrl = chat => '/api/chats/' + chat.id + '/download';

export function Icon({ label, children, ...props }) {
  return <Tooltip title={label} arrow enterDelay={550}>
    <IconButton aria-label={label} {...props}>{children}</IconButton>
  </Tooltip>;
}

export function Modal({ title, close, children }) {
  return <Dialog open onClose={close} maxWidth="xs" fullWidth aria-labelledby="dialog-heading">
    <DialogTitle className="modal-heading" id="dialog-heading">
      {title}
      <Icon label="Close" onClick={close}><X size={20}/></Icon>
    </DialogTitle>
    <DialogContent>{children}</DialogContent>
  </Dialog>;
}

export function Cover({ url, wide = false, children }) {
  const [failed, setFailed] = useState('');
  return <span className={wide ? 'cover video' : 'cover'}>
    {url && failed !== url
      ? <img src={url} alt="" onError={() => setFailed(url)}/>
      : <Disc3 size={26}/>}
    {children}
  </span>;
}

const examples = [
  ['Midnight City', 'M83', 'c82449a6fb6a40d947b79a2328ae0eb6'],
  ['Blinding Lights', 'The Weeknd', 'fd00ebd6d30d7253f813dba3bb1c66a9'],
  ['Get Lucky', 'Daft Punk', '311bba0fc112d15f72c8b5a65f0456c1'],
];

function Wave() {
  const peaks = [5, 10, 17, 12, 7, 19, 31, 17, 11, 21, 44, 56, 33, 14, 8, 22, 39, 55, 86, 66, 43, 27, 13, 23, 37, 28, 13, 7, 15, 27, 36, 22, 15, 9, 4];
  return <svg className="wave" viewBox="0 0 244 100" aria-hidden="true">
    {peaks.map((height,i) => <path key={i} d={`M${i*7+3} ${50-height/2}v${height}`} stroke="currentColor" strokeWidth="3.4" strokeLinecap="round"/>)}
  </svg>;
}

export function Welcome({ search, busy }) {
  return <div className="welcome">
    <div className="hero"><Wave/><img className="record" alt="" src="/record.webp"/><Wave/></div>
    <h1>What’s your next track?</h1>
    <p>Search YouTube by song title. Add the artist if you know it.</p>
    <div className="suggestions" aria-label="Example searches">
      {examples.map(([title, artist, hash]) =>
        <ButtonBase className="example" key={title} disabled={busy} onClick={() => search(title + ' by ' + artist)}>
          <Cover url={'https://cdn-images.dzcdn.net/images/cover/' + hash + '/250x250-000000-80-0-0.jpg'}/>
          <span className="lines"><b>{title}</b><small>{artist}</small></span>
          <ArrowUpRight size={17}/>
        </ButtonBase>)}
    </div>
  </div>;
}
