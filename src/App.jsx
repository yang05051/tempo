import React, { useId, useMemo, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { Button, ButtonBase, Drawer, Menu, MenuItem, Snackbar, Switch, TextField, ThemeProvider, createTheme, useMediaQuery } from '@mui/material';
import { AudioLines, Check, CircleHelp, Download, Ellipsis, FolderDown, History, Menu as MenuIcon, MessageCircle, Moon, PanelLeft, Pin, PinOff, Plus, Search, Settings2, Sun, Trash2, X } from 'lucide-react';
import '@fontsource-variable/dm-sans';
import { Cover, Icon, Modal, rates } from './common';
import { demo, downloadProps } from './tempoClient';
import { Checkpoints } from './Checkpoints';
import Conversation from './Conversation';
import useChats, { running } from './useChats';
import './styles.css';
import './sidebar.css';
import './metadata.css';
import { SourceSettings, savedPriorities } from './SourceSettings';

const accent = '#693ded';
const font = '"DM Sans Variable", system-ui, sans-serif';
function getTheme(dark) {
  return createTheme({
    palette: {
      mode: dark ? 'dark' : 'light', primary: { main: dark ? '#b39aff' : accent },
      background: { paper: dark ? '#22212c' : '#fff' },
    },
    typography: { fontFamily: font, button: { textTransform: 'none', fontWeight: 650, letterSpacing: 'normal' } },
    shape: { borderRadius: 14 },
    components: {
      MuiButton: { defaultProps: { disableElevation: true }, styleOverrides: { root: { borderRadius: 28, padding: '10px 19px', lineHeight: 1.5 } } },
      MuiIconButton: { styleOverrides: { root: { color: 'var(--secondary)' } } },
      MuiDialog: { styleOverrides: { paper: { borderRadius: 24, margin: 16, width: 'calc(100% - 32px)' } } },
    },
  });
}

function ChatActions({ chat, send, busy, newChat }) {
  const [anchor, setAnchor] = useState(null);
  const [confirm, setConfirm] = useState(false);
  const menuId = useId();
  const label = newChat ? 'Chat options' : 'Chat options for ' + chat.query;

  function pin() {
    setAnchor(null);
    send('pin', { pinned: !chat.pinned }, chat.id);
  }
  return <>
    <Icon className="chat-options" label="Chat options" aria-label={label} aria-haspopup="menu"
      aria-expanded={!!anchor} aria-controls={anchor ? menuId : undefined}
      onClick={event => setAnchor(event.currentTarget)}>
      <Ellipsis size={newChat ? 22 : 18}/>
    </Icon>
    {anchor && <Menu open anchorEl={anchor} onClose={() => setAnchor(null)}
      anchorOrigin={{ vertical: 'bottom', horizontal: 'right' }}
      transformOrigin={{ vertical: 'top', horizontal: 'right' }}
      slotProps={{ list: { id: menuId, 'aria-label': label } }}>
      {newChat && <MenuItem onClick={() => { setAnchor(null); newChat(); }}><Plus size={18}/> New chat</MenuItem>}
      <MenuItem disabled={busy} onClick={pin}>
        {chat.pinned ? <PinOff size={18}/> : <Pin size={18}/>}
        {chat.pinned ? 'Unpin chat' : 'Pin chat'}
      </MenuItem>
      <MenuItem disabled={busy} onClick={() => { setAnchor(null); setConfirm(true); }} sx={{ color: 'error.main' }}>
        <Trash2 size={18}/> Delete chat
      </MenuItem>
    </Menu>}
    {confirm && <Modal title="Delete chat?" close={() => setConfirm(false)}>
      <p className="delete-warning">This permanently deletes <b>“{chat.query}”</b> and its audio files. Any work in progress will stop.</p>
      <div className="buttons">
        <Button autoFocus onClick={() => setConfirm(false)}>Cancel</Button>
        <Button disabled={busy} variant="contained" color="error" onClick={() => send('delete', {}, chat.id)}>Delete</Button>
      </div>
    </Modal>}
  </>;
}

function ChatList({ list, active, open, send, busy }) {
  return list.map(chat => <div key={chat.id} className={'chat-row' + (active === chat.id ? ' current' : '')}>
    <ButtonBase className="chat-link" onClick={() => open(chat.id)} title={chat.query}
      aria-current={active === chat.id ? 'page' : undefined}>
      {chat.selected?.thumbnail ? <Cover url={chat.selected.thumbnail}/> : <MessageCircle size={18}/>}
      <span>{chat.query}</span>
      {running(chat) && <AudioLines size={16} className="pulsing"/>}
    </ButtonBase>
    {send && <ChatActions {...{ chat, send, busy }}/>}
  </div>);
}

function Sidebar({ chats, chat, open, show, collapse, compact, send, busy }) {
  const pinned = chats.filter(c => c.pinned);
  const recent = chats.filter(c => !c.pinned);
  const listProps = { active: chat?.id, open, send, busy };
  return <aside>
    <div className="brand"><img src="/tempo.svg" alt=""/>Tempo
      <Icon label="Close sidebar" onClick={collapse}>{compact ? <X size={20}/> : <PanelLeft size={20}/>}</Icon>
    </div>
    <Button variant="contained" className="new-chat" onClick={() => open()} startIcon={<Plus size={21}/>}>New chat</Button>
    <nav>
      <ButtonBase onClick={() => show('search')}><Search size={20}/> Search chats</ButtonBase>
      <ButtonBase onClick={() => show('downloads')}><FolderDown size={20}/> Downloads</ButtonBase>
    </nav>
    <div className="recents">
      {pinned.length > 0 && <>
        <h2><Pin size={14}/> Pinned</h2>
        <ChatList list={pinned} {...listProps}/>
      </>}
      {(recent.length > 0 || !chats.length) && <h2>Recent chats</h2>}
      <ChatList list={recent} {...listProps}/>
      {!chats.length && <div className="no-chats"><History size={23}/><span>Your chats will appear here</span></div>}
    </div>
    <nav className="settings">
      <ButtonBase onClick={() => show('settings')}><Settings2 size={20}/> Settings</ButtonBase>
    </nav>
  </aside>;
}

function Library({ chats, open, downloads }) {
  const [query, setQuery] = useState('');
  const list = chats.filter(c => downloads ? c.state === 'ready' && c.expires > Date.now()
    : [c.query, c.selected?.artist, c.selected?.title, c.selected?.album].join(' ').toLowerCase().includes(query.trim().toLowerCase()));
  return downloads ? <>
    <p className="muted">Each MP3 is available for 24 hours after it’s ready.</p>
    {list.map(c => <div className="download-row" key={c.id}>
      <ButtonBase onClick={() => open(c.id)}>
        <Cover url={c.hasCover && c.selected.thumbnail}/>
        <span className="lines"><b>{c.selected.title}</b><small>{c.selected.artist || c.selected.album || c.bitrate + ' kbps'}</small></span>
      </ButtonBase>
      <Icon component="a" {...downloadProps(c)} label={'Download ' + c.selected.title}><Download size={20}/></Icon>
    </div>)}
    {!list.length && <p className="empty">No downloads yet</p>}
  </> : <>
    <TextField label="Song or artist" autoFocus size="small" fullWidth value={query} onChange={e => setQuery(e.target.value)} sx={{ my: 1 }}/>
    <ChatList list={list} open={open}/>
    {!list.length && <p className="empty">{chats.length ? 'No matching chats' : 'No chats yet'}</p>}
  </>;
}

function Help() {
  return <div className="help">
    <ol>
      <li><b>Find a song</b><p>Type a song title. Add the artist if you know it, like “Carefree by Kevin MacLeod”. Choose a YouTube result up to 30 minutes long.</p></li>
      <li><b>Choose your bitrate</b><p>Choose up to 320 kbps. Higher bitrates make larger files. The original audio limits the quality. You can set a default in Settings.</p></li>
      <li><b>Match the album</b><p>While the MP3 converts, confirm the title and optionally add an artist. Choose a ranked release or enter an ISRC, barcode or Deezer link to narrow the search. Open a match to see how it scored. Use Customize metadata to switch sources, type your own values or upload a cover. You can reorder sources in Settings.</p></li>
      <li><b>Save your MP3</b><p>Preview the track in the chat. Download it here or in Downloads for 24 hours.</p></li>
    </ol>
    <p>Use <b>Revert...</b> or the arrow beside an earlier message to return to that step. This clears later choices.</p>
    <p>Pin a chat from its options menu to keep it at the top. All chats expire 14 days after the last change.</p>
    <p>Only download music you own or have permission to use.</p>
  </div>;
}

function App() {
  const { chats, chat, busy, send, openChat, error, setError, offline } = useChats();
  const compact = useMediaQuery('(max-width: 840px)');
  const [drawer, setDrawer] = useState(false);
  const [collapsed, setCollapsed] = useState(false);
  const [modal, show] = useState('');
  const [draftId, reset] = useState(0);
  const [dark, setDark] = useState(localStorage.getItem('theme') === 'dark');
  const [priorities, setPriorities] = useState(savedPriorities);
  const [rate, setRate] = useState(Number(localStorage.getItem('bitrate')) || 320);
  const theme = useMemo(() => getTheme(dark), [dark]);
  document.documentElement.dataset.theme = dark ? 'dark' : 'light';

  function toggle() {
    localStorage.setItem('theme', dark ? 'light' : 'dark');
    setDark(!dark);
  }
  function setDefault(value) {
    setRate(value);
    localStorage.setItem('bitrate', value);
  }
  function open(id) {
    setDrawer(false);
    show('');
    openChat(id);
    if (!id) reset(v => v + 1);
  }
  const sidebar = <Sidebar {...{ chats, chat, open, show, compact, send, busy }} collapse={() => compact ? setDrawer(false) : setCollapsed(true)}/>;
  const names = { search: 'Search chats', downloads: 'Downloads', settings: 'Settings', help: 'How it works' };

  return <ThemeProvider theme={theme}>
    {compact ? <Drawer open={drawer} onClose={() => setDrawer(false)}>{sidebar}</Drawer> : !collapsed && sidebar}
    <main>
      <header>
        {(compact || collapsed) && <Icon label="Open sidebar" onClick={() => compact ? setDrawer(true) : setCollapsed(false)}>
          {compact ? <MenuIcon size={22}/> : <PanelLeft size={20}/>}
        </Icon>}
        <div className="heading">{chat?.query || 'New chat'}</div>
        <div className="tools">
          {chat && <Checkpoints key={chat.id + '/' + chat.revision} chat={chat} send={send} busy={busy}/>}
          <ButtonBase className="help-btn" aria-label="How it works" onClick={() => show('help')}><CircleHelp size={18}/><span>How it works</span></ButtonBase>
          <Icon label={dark ? 'Light mode' : 'Dark mode'} onClick={toggle}>{dark ? <Sun size={21}/> : <Moon size={21}/>}</Icon>
          {chat && <ChatActions key={chat.id} {...{ chat, send, busy }} newChat={() => open()}/>}
        </div>
      </header>
      {demo && <demo.Banner/>}
      {offline && <div className="offline" role="status">{demo?.offline || 'Can’t reach the server. Reconnecting…'}</div>}
      <Conversation key={chat ? chat.id + '/' + chat.revision : 'draft' + draftId} {...{ chat, send, busy, rate, priorities }} newChat={() => open()}/>
    </main>
    {modal && <Modal title={names[modal]} close={() => show('')}>
      {(modal === 'downloads' || modal === 'search') && <Library chats={chats} open={open} downloads={modal === 'downloads'}/>}
      {modal === 'help' && (demo ? <demo.Help/> : <Help/>)}
      {modal === 'settings' && <>
        <p>Default MP3 bitrate</p>
        <div className="rates">{rates.map(value => <ButtonBase key={value} className={value === rate ? 'chosen' : ''} onClick={() => setDefault(value)}>
          {value === rate && <Check size={14}/>}{value} kbps
        </ButtonBase>)}</div>
        <label className="toggle">Dark mode <Switch checked={dark} onChange={toggle}/></label>
        <SourceSettings priorities={priorities} change={setPriorities}/>
        {demo && <demo.Reset/>}
      </>}
    </Modal>}
    <Snackbar open={!!error} message={error} autoHideDuration={6000} onClose={() => setError('')}/>
  </ThemeProvider>;
}

createRoot(document.getElementById('root')).render(<App/>);
