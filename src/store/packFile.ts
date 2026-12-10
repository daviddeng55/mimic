/**
 * Pack files: `.mimic.json` (the landmarks and steps) or `.mimic.zip` (pack.json plus the
 * tutorial video, so the coach can show the expert's real hands on another device).
 */
import { PackError, parsePack, uid } from '../core/skillpack';
import type { SkillPack } from '../core/types';
import { looksLikeZip, makeZip, readZip } from '../core/zip';
import { getMedia, saveMedia, type MediaRecord } from './db';

const VIDEO_TYPES: Record<string, string> = {
  mp4: 'video/mp4',
  m4v: 'video/mp4',
  webm: 'video/webm',
  mov: 'video/quicktime',
  ogv: 'video/ogg',
  mkv: 'video/x-matroska',
};

function ext(name: string): string {
  return /\.([a-z0-9]+)$/i.exec(name)?.[1]?.toLowerCase() ?? '';
}

function extForMedia(m: Pick<MediaRecord, 'name' | 'mime'>): string {
  const e = ext(m.name);
  if (VIDEO_TYPES[e]) return e;
  return Object.entries(VIDEO_TYPES).find(([, t]) => t === m.mime)?.[0] ?? 'mp4';
}

export function slug(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'skill';
}

export interface PackExport {
  name: string;
  blob: Blob;
  /** true when the file is a zip with the video in it */
  withVideo: boolean;
}

/** The pack as a file: a zip with its video when this device has the video, else JSON. */
export async function exportPack(pack: SkillPack): Promise<PackExport> {
  const json = JSON.stringify(pack);
  const media = pack.source.mediaId ? await getMedia(pack.source.mediaId).catch(() => undefined) : undefined;
  const base = slug(pack.name);
  if (!media) return { name: `${base}.mimic.json`, blob: new Blob([json], { type: 'application/json' }), withVideo: false };
  const readme = [
    `${pack.name} — a Mimic skill pack`,
    '',
    'pack.json      hand landmarks and steps (import it into Mimic: Index sheet, Import pack)',
    `video.${extForMedia(media)}     the tutorial it was extracted from (${media.name})`,
    '',
    'Import the whole .zip to keep the video with the pack.',
    '',
  ].join('\n');
  const blob = await makeZip([
    { name: 'pack.json', data: json },
    { name: `video.${extForMedia(media)}`, data: media.blob },
    { name: 'README.txt', data: readme },
  ]);
  return { name: `${base}.mimic.zip`, blob, withVideo: true };
}

export interface PackVideo {
  blob: Blob;
  name: string;
  mime: string;
}

/** Reads a `.mimic.json` or `.mimic.zip`. Throws PackError (or Error) with a readable message. */
export async function readPackFile(f: Blob): Promise<{ pack: SkillPack; video?: PackVideo }> {
  if (!(await looksLikeZip(f))) {
    let raw: unknown;
    try {
      raw = JSON.parse(await f.text());
    } catch {
      throw new PackError('This is neither a skill pack (.mimic.json) nor a pack with its video (.mimic.zip).');
    }
    return { pack: parsePack(raw) };
  }
  const entries = await readZip(f);
  const pj = entries.find((e) => e.name === 'pack.json') ?? entries.find((e) => ext(e.name) === 'json' && !e.name.includes('/'));
  if (!pj) throw new PackError('This zip has no pack.json in it.');
  let raw: unknown;
  try {
    raw = JSON.parse(await (await pj.blob()).text());
  } catch {
    throw new PackError('The pack.json in this zip is not valid JSON.');
  }
  const pack = parsePack(raw);
  const ve = entries.find((e) => VIDEO_TYPES[ext(e.name)] && !e.name.startsWith('__MACOSX/'));
  if (!ve) return { pack };
  const mime = VIDEO_TYPES[ext(ve.name)];
  const blob = await ve.blob();
  return { pack, video: { blob: blob.type ? blob : new Blob([blob], { type: mime }), name: ve.name, mime } };
}

/**
 * Stores an imported video unless this device already has it (the same pack imported again),
 * and returns the media id for the pack.
 */
export async function keepVideo(pack: SkillPack, video: PackVideo): Promise<string> {
  const want = pack.source.mediaId;
  const have = want ? await getMedia(want).catch(() => undefined) : undefined;
  if (want && have && have.bytes === video.blob.size) return want;
  const id = want && !have ? want : uid('media');
  await saveMedia({
    id,
    blob: video.blob,
    name: pack.source.fileName && pack.source.fileName !== 'unknown' ? pack.source.fileName : video.name,
    mime: video.mime,
    bytes: video.blob.size,
    width: pack.source.width,
    height: pack.source.height,
    duration: pack.source.durationSec,
    createdAt: new Date().toISOString(),
  });
  return id;
}
