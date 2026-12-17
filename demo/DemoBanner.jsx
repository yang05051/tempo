import React, { useState } from 'react';
import { Button } from '@mui/material';
import { ArrowUpRight, AudioLines, RotateCcw } from 'lucide-react';
import { resetDemo } from './api.js';
import './demo.css';

export function Banner() {
  return <div className="demo-banner">
    <b><AudioLines size={16}/> Demo mode</b>
    <span>Explore Tempo with sample music.</span>
    <a href="https://github.com/yang05051/tempo#run-with-docker" target="_blank" rel="noreferrer">
      Self-host Tempo <ArrowUpRight size={15}/>
    </a>
  </div>;
}

export function Help() {
  return <div className="help">
    <ol>
      <li><b>Pick a sample</b><p>Choose a track on the welcome screen or search by title or artist. Both video choices use the same original clip.</p></li>
      <li><b>Choose a bitrate</b><p>Watch a simulated conversion. Each sample is available at all seven bitrates, from 96 to 320 kbps.</p></li>
      <li><b>Compare releases</b><p>Confirm the song details to see matches from a fictional catalog. Open a release to inspect the score, edit tags or choose a cover. Try changing the source order in Settings.</p></li>
      <li><b>Save your MP3</b><p>Preview and download the sample with your edits embedded in the file. Use Revert to try another release.</p></li>
    </ol>
    <p>Chats and covers stay in this browser. Downloads expire after 24 hours and chats after 14 days of inactivity. Choose Reset demo in Settings to clear them sooner.</p>
    <p>Self-host Tempo to search YouTube and convert your own music.</p>
  </div>;
}

export function Reset() {
  const [confirm, setConfirm] = useState(false);
  function reset() {
    resetDemo();
    for (const key of ['active', 'theme', 'bitrate', 'tempo.sourcePriorities']) localStorage.removeItem(key);
    window.location.reload();
  }
  return <section className="demo-reset">
    {confirm ? <>
      <b>Reset demo?</b>
      <p className="muted">Clear demo chats, covers, downloads and settings in this browser. Files you already downloaded will stay on your device.</p>
      <div className="buttons">
        <Button autoFocus onClick={() => setConfirm(false)}>Cancel</Button>
        <Button variant="contained" color="error" onClick={reset}>Reset demo</Button>
      </div>
    </> : <Button startIcon={<RotateCcw size={16}/>} onClick={() => setConfirm(true)}>Reset demo</Button>}
  </section>;
}
