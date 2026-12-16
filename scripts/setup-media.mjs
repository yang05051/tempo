import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, lstatSync, symlinkSync, unlinkSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const tools = fileURLToPath(new URL('../.tools/', import.meta.url));
const bin = join(tools, 'bin');
const python = join(bin, 'python');
const ffmpeg = join(bin, 'ffmpeg');

function setup() {
  if (process.platform === 'win32') {
    throw new Error('Use WSL for local setup, or install yt-dlp and FFmpeg on PATH.');
  }
  if (!existsSync(python)) {
    const candidates = process.env.PYTHON ? [process.env.PYTHON] : ['python3', 'python'];
    const interpreter = candidates.find(command =>
      spawnSync(command, ['-c', 'import sys, venv; sys.exit(sys.version_info < (3, 11))']).status === 0
    );
    if (!interpreter) {
      throw new Error('Install Python 3.11+ with venv or set PYTHON to its executable path.');
    }
    execFileSync(interpreter, ['-m', 'venv', tools], { stdio: 'inherit' });
  }

  execFileSync(python, [
    '-m', 'pip', '--require-virtualenv', '--disable-pip-version-check', 'install', '--no-cache-dir', '--upgrade',
    'yt-dlp[default]', 'imageio-ffmpeg',
  ], { stdio: 'inherit' });

  // Expose the packaged binary under the standard name used by yt-dlp.
  const executable = execFileSync(python, [
    '-c', 'import imageio_ffmpeg, shutil, yt_dlp_ejs; print(shutil.which(imageio_ffmpeg.get_ffmpeg_exe()) or "")',
  ], { encoding: 'utf8' }).trim();
  if (!executable) throw new Error('Could not locate the FFmpeg executable.');
  if (!existsSync(ffmpeg)) {
    // An upgrade may leave a dangling link to the previous binary.
    if (lstatSync(ffmpeg, { throwIfNoEntry: false })?.isSymbolicLink()) unlinkSync(ffmpeg);
    symlinkSync(relative(bin, executable), ffmpeg);
  }

  const version = execFileSync(join(bin, 'yt-dlp'), ['--ignore-config', '--version'], { encoding: 'utf8' });
  const info = execFileSync(ffmpeg, ['-version'], { encoding: 'utf8' });
  console.log(`Ready: yt-dlp ${version.trim()} and ${info.split('\n')[0]}`);
}

try {
  setup();
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
