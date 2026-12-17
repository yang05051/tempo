import React, { useLayoutEffect, useRef, useState } from 'react';
import {
  Button, ButtonBase, CircularProgress, IconButton, LinearProgress, TextField,
} from '@mui/material';
import {
  ArrowUp, Check, CircleCheck, Download, ExternalLink, Music2, Plus,
} from 'lucide-react';
import { Cover, Icon, Suggestions, Welcome, rates } from './common';
import { audioUrl, demo, downloadProps, videoUrl } from './tempoClient';
import { RevertButton } from './Checkpoints';
import { songDetails } from '../shared/songDetails';
import { parseIdentifier } from '../shared/metadata';
import { MetadataDialog, ReleaseRow } from './Metadata';

function Reply({ children, card = false }) {
  return <div className="reply">
    <img src="/tempo.svg" alt="Tempo"/>
    <div className={card ? 'bubble card' : 'bubble'}>{children}</div>
  </div>;
}

function Mine({ children, ...props }) {
  return <div className="sent">
    <RevertButton {...props}/>
    <div className="mine">{children}</div>
  </div>;
}

function Waiting({ children }) {
  return <Reply><div className="inline" role="status"><CircularProgress size={17}/>{children}</div></Reply>;
}

function List({ items, render }) {
  const [all, expand] = useState(false);
  return <>
    <div className="choices">{items.slice(0, all ? items.length : 3).map(render)}</div>
    {items.length > 3 && <Button size="small" className="expand" onClick={() => expand(!all)}>
      {all ? 'Show fewer' : 'Show ' + (items.length - 3) + ' more'}
    </Button>}
  </>;
}

function Video({ item }) {
  const time = Math.floor(item.duration / 60) + ':' + String(item.duration % 60).padStart(2, '0');
  const views = item.views ? new Intl.NumberFormat('en', { notation: 'compact', maximumFractionDigits: 1 }).format(item.views) + ' views' : '';
  return <>
    <Cover wide url={item.thumbnail}><span>{time}</span></Cover>
    <span className="lines"><b>{item.title}</b><small>{[item.channel, views].filter(Boolean).join(' · ')}</small></span>
  </>;
}

const videoPrompt = demo?.videoPrompt || 'Which YouTube result would you like?';

function Videos({ chat, send, busy }) {
  return <Reply card>
    <b>{videoPrompt}</b>
    <List items={chat.videos} render={item => <div key={item.id} className="video-choice">
      <ButtonBase className="item" disabled={busy || chat.lookup === 'loading'}
        onClick={() => send('choose', { videoId: item.id })}><Video item={item}/></ButtonBase>
      {videoUrl && <Icon component="a" href={videoUrl(item)} target="_blank" rel="noreferrer" label="Open on YouTube">
        <ExternalLink size={17}/>
      </Icon>}
    </div>}/>
  </Reply>;
}

function Bitrate({ video, change, rate, busy, send }) {
  const [value, setValue] = useState(rate);
  return <Reply card>
    <b>Choose your MP3 bitrate</b>
    <p className="muted">{demo?.bitrateNote || 'Larger files can preserve more detail from the source.'}</p>
    <div className="rates">{rates.map(v => <ButtonBase key={v} aria-pressed={v === value} className={v === value ? 'chosen' : ''} onClick={() => setValue(v)}>
      {value === v && <Check size={14}/>}{v} kbps
    </ButtonBase>)}</div>
    <div className="buttons">
      <Button onClick={change} disabled={busy}>Change video</Button>
      <Button variant="contained" disabled={busy} onClick={() => send('convert', { videoId: video.id, bitrate: value })}>Convert to MP3</Button>
    </div>
  </Reply>;
}

function Progress({ chat }) {
  const working = chat.state === 'converting';
  const stage = chat.stage === 'downloading' ? 'Downloading audio' : 'Encoding MP3';
  return <Reply card>
    <div className="progress-title">
      <span className="inline">{!working && <CircleCheck size={18}/>}<b>{working ? stage : 'Audio converted'}</b></span>
      <small>{working && chat.percent > 0 && chat.percent + '% · '}{chat.bitrate} kbps</small>
    </div>
    {working && <LinearProgress variant={chat.percent ? 'determinate' : 'indeterminate'} value={chat.percent}/>}
  </Reply>;
}

function TrackInfo({ match, cover = true }) {
  return <>
    <Cover url={cover && match.thumbnail}/>
    <span className="lines">
      <b>{match.title}</b>
      {(match.artist || match.album) && <small>{[match.artist, match.album].filter(Boolean).join(' · ')}</small>}
      <small>{[match.year, match.genre, match.source].filter(Boolean).join(' · ')}</small>
    </span>
  </>;
}

function Matches({ chat, send, busy, edit }) {
  const [selection, show] = useState(null);
  const { matches, previousSelection } = chat;
  const canResume = previousSelection && (Object.keys(previousSelection.overrides).length > 0 || previousSelection.coverUpload);
  return <Reply card>
    <b>{chat.lookupError || (matches.length ? 'Which release should I use for the tags?' : 'I couldn’t find this song in the catalogs.')}</b>
    {!matches.length && !chat.lookupError && !chat.details.identifier &&
      <p className="muted">Choose Edit search to try an ISRC, barcode or Deezer link.</p>}
    {chat.tagError && <p role="alert">{chat.tagError}</p>}
    {canResume && <div><Button onClick={() => show({ index: previousSelection.index, resume: true })}>Review previous edits</Button></div>}
    {matches.length > 0 && <List items={matches} render={(item, index) =>
      <ReleaseRow key={index} item={item} first={index === 0 && item.score != null} open={() => show({ index })}/>}/>}
    <div className="buttons">
      <Button onClick={edit}>Edit search</Button>
      <Button variant="outlined" onClick={() => show({ index: -1 })}>Enter manually</Button>
    </div>
    {selection && <MetadataDialog {...{ chat, send, busy }} {...selection} close={() => show(null)}/>}
  </Reply>;
}

function Finished({ chat, newChat }) {
  return <Reply card>
    <b>Your MP3 is ready</b>
    <div className="track"><TrackInfo match={chat.selected} cover={chat.hasCover}/></div>
    {chat.selected.artwork && !chat.hasCover && <small>The cover couldn’t be retrieved. The other tags are included.</small>}
    <audio controls preload="metadata" src={audioUrl(chat)} aria-label="Preview MP3"/>
    <small>{(chat.size / 1e6).toFixed(1)} MB · {chat.bitrate} kbps · Expires {new Date(chat.expires).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}</small>
    <div className="buttons">
      <Button onClick={newChat} startIcon={<Plus size={16}/>}>New chat</Button>
      <Button component="a" variant="contained" {...downloadProps(chat)} startIcon={<Download size={18}/>}>Download MP3</Button>
    </div>
  </Reply>;
}

function Composer({ search, busy, initial = '', placeholder }) {
  const [text, setText] = useState(initial);
  const input = useRef(null);
  async function submit(event) {
    event.preventDefault();
    if (!text.trim()) return input.current.focus();
    if (await search(text.trim())) setText('');
  }
  return <footer>
    <form className="composer" onSubmit={submit}>
      <Music2 size={22}/>
      <input ref={input} aria-label="Song title or song and artist" placeholder={placeholder || demo?.placeholder || 'Type a song title…'} autoFocus={!!initial}
        value={text} onChange={e => setText(e.target.value)} maxLength={300} autoComplete="off"/>
      <IconButton className="send" type="submit" aria-label="Send request" disabled={busy}><ArrowUp size={23} strokeWidth={2.4}/></IconButton>
    </form>
    <small>{demo?.footer || 'Only download music you own or have permission to use.'}</small>
  </footer>;
}

function Details({ chat, send, busy, done, priorities }) {
  const { initial, suggestion } = songDetails(chat);
  const [values, setValues] = useState(demo && !chat.details && suggestion ? suggestion : initial);
  const [direct, setDirect] = useState(!!initial.identifier);
  const [invalid, setInvalid] = useState(false);
  function change(event) {
    setValues({ ...values, [event.target.name]: event.target.value });
  }
  async function submit(event) {
    event.preventDefault();
    const identifier = direct ? values.identifier?.trim() || undefined : undefined;
    if (identifier && !parseIdentifier(identifier)) return setInvalid(true);
    if (await send('lookup', { title: values.title, artist: values.artist, identifier, priorities })) done();
  }
  return <footer>
    <form className="details" id="metadata-lookup" onSubmit={submit}>
      <TextField size="small" fullWidth name="title" label="Song title" required value={values.title} onChange={change}
        slotProps={{ htmlInput: { maxLength: 150 } }}/>
      <TextField size="small" fullWidth name="artist" label="Artist (optional)" value={values.artist} onChange={change}
        slotProps={{ htmlInput: { maxLength: 150 } }}/>
      <IconButton className="send" type="submit" disabled={busy} aria-label="Search metadata"><ArrowUp size={23}/></IconButton>
    </form>
    {direct && <div className="lookup-code">
      <TextField size="small" fullWidth autoFocus name="identifier" label="ISRC, barcode or Deezer link"
        value={values.identifier || ''} error={invalid} onChange={e => { change(e); setInvalid(false); }}
        slotProps={{ htmlInput: { form: 'metadata-lookup', maxLength: 512 } }}
        helperText={invalid ? 'Enter an ISRC, a barcode or a full Deezer track or album URL.' : 'Album lookups use the song title above.'}/>
    </div>}
    <Button size="small" disabled={busy} aria-expanded={direct} onClick={() => { setDirect(!direct); setInvalid(false); }}>
      {direct ? 'Use title and artist only' : 'Add ISRC, barcode or Deezer link'}
    </Button>
    {suggestion && (values.title !== suggestion.title || values.artist !== suggestion.artist) &&
      <Button size="small" disabled={busy} sx={{ mt: 1, overflowWrap: 'anywhere' }} onClick={() => setValues({ ...values, ...suggestion })}>
        Use “{suggestion.title}” by {suggestion.artist} {demo ? '' : 'from YouTube'}
      </Button>}
  </footer>;
}

export default function Conversation({ chat, send, busy, rate, priorities, newChat }) {
  const [editing, edit] = useState(false);
  const scroll = useRef(null);
  const state = chat?.state;
  const retry = ['expired', 'failed'].includes(state);
  const choosing = state === 'results' || retry;
  const selected = !choosing && chat?.video;
  const tagging = ['converting', 'converted', 'tagging', 'ready'].includes(state);
  const details = tagging && !chat.selected && (editing || !chat.lookup);
  const search = query => send('search', { query });
  useLayoutEffect(() => {
    if (!scroll.current) return;
    scroll.current.scrollTop = scroll.current.scrollHeight;
    // Keep the first result visible when the list is taller than the screen.
    scroll.current.querySelector('.release-row.best')?.scrollIntoView({ block: 'nearest' });
  }, [state, editing, chat?.lookup, chat?.discovery, chat?.selected?.album, chat?.tagError]);

  if (!chat || state === 'draft') return <>
    <div className="start"><Welcome search={search} busy={busy}/></div>
    <Composer search={search} busy={busy} initial={chat?.query}/>
  </>;
  const controls = { chat, send, busy };
  return <>
    <div className="transcript" ref={scroll}>
      <div className="messages" role="log" aria-label="Conversation">
        <time>{new Date(chat.created).toLocaleString(undefined, { weekday: 'long', hour: 'numeric', minute: '2-digit' })}</time>
        <Mine {...controls} point="search">{chat.query}</Mine>
        {state === 'searching' && <Waiting>{demo?.searching || 'Searching YouTube…'}</Waiting>}
        {state === 'searchError' && <Reply>{chat.error} <Button disabled={busy} onClick={() => search(chat.query)}>Retry</Button></Reply>}
        {state === 'results' && !chat.videos.length && (demo
          ? <Reply card><b>{demo.noResults}</b><Suggestions {...{ search, busy }}/></Reply>
          : <Reply>I couldn’t find a video under 30 minutes. Try another title or artist.</Reply>)}
        {retry && <Reply>{chat.error || 'This MP3 has expired. Choose a result to make it again.'}</Reply>}
        {choosing && !!chat.videos.length && <Videos {...controls}/>}
        {selected && <>
          <Reply>{videoPrompt}</Reply>
          <Mine {...controls} point="video"><div className="chosen-video"><Video item={selected}/></div></Mine>
        </>}
        {state === 'bitrate' && <Bitrate video={selected} change={() => send('revert', { checkpoint: 'video', revision: chat.revision })} {...{ send, busy, rate }}/>}
        {tagging && <>
          <Reply>What bitrate would you like?</Reply>
          <Mine {...controls} point="bitrate">{chat.bitrate} kbps</Mine>
          <Progress chat={chat}/>
          <Reply>Which song title and artist should I use to find the album and cover art?</Reply>
          {!details && chat.details && <Mine {...controls} point="details">{[chat.details.title, chat.details.artist].filter(Boolean).join(' by ')}{chat.details.identifier && ' · ' + chat.details.identifier}</Mine>}
          {chat.lookup === 'loading' && <Waiting>
            {chat.discovery === 'retrying' ? 'Checking identifiers against Deezer…'
              : chat.discovery === 'searching' ? 'Looking for recording codes and album links…'
                : 'Looking up releases…'}
          </Waiting>}
          {!details && ['done', 'error'].includes(chat.lookup) && !chat.selected &&
            <Matches key={chat.lookupId} {...{ chat, send, busy }} edit={() => edit(true)}/>}
          {chat.selected && <Reply>Which release should I use for the tags?</Reply>}
          {chat.selected && <Mine {...controls} point="release">{chat.selected.album || chat.selected.title}{chat.selected.year && ' · ' + chat.selected.year}</Mine>}
          {chat.selected && state === 'converting' && <Waiting>Tags selected. Finishing the audio…</Waiting>}
          {state === 'tagging' && <Waiting>Saving the tags to your MP3…</Waiting>}
          {state === 'ready' && <Finished {...{ chat, newChat }}/>}
        </>}
      </div>
    </div>
    {(state === 'searchError' || (choosing && chat.lookup !== 'loading')) &&
      <Composer {...{ search, busy }} placeholder="Try a different song or artist…"/>}
    {details && <Details {...controls} priorities={priorities} done={() => edit(false)}/>}
  </>;
}
