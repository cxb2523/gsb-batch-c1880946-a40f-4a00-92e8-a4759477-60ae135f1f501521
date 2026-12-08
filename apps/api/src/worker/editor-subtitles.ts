import { type SubtitleClip, type Timeline, orderedTracks } from '@video/contracts';

function assTime(ms: number) {
  const time = Math.round(ms / 10);
  return `${Math.floor(time / 360000)}:${String(Math.floor(time / 6000) % 60).padStart(2, '0')}:${String(Math.floor(time / 100) % 60).padStart(2, '0')}.${String(time % 100).padStart(2, '0')}`;
}

const assColor = (rgb: string) => '&H00' + rgb.slice(5, 7) + rgb.slice(3, 5) + rgb.slice(1, 3);

function event(clip: SubtitleClip, layer: number, timeline: Timeline) {
  const style = clip.style;
  const font =
    (style.fontFamily ?? 'sans-serif')
      .replace(/[\\{},\r\n]/g, '')
      .replaceAll(String.fromCharCode(0), '') || 'sans-serif';
  const alignment = style.alignment === 'left' ? 1 : style.alignment === 'right' ? 3 : 2;
  const text = clip.text
    .replaceAll('\\', '\\' + String.fromCharCode(0x200b))
    .replaceAll('{', '｛')
    .replaceAll('}', '｝')
    .replace(/\r\n?|\n/g, '\\N');
  const x = Math.round((style.x ?? 0.5) * timeline.width);
  const y = Math.round((style.y ?? 0.9) * timeline.height);
  const override = `{\\an${alignment}\\pos(${x},${y})\\fn${font}\\fs${style.fontSize ?? Math.round(timeline.height * 0.045)}\\c${assColor(style.color ?? '#ffffff')}&\\3c${assColor(style.outlineColor ?? '#000000')}&\\bord${style.outlineWidth ?? 2}}`;
  return `Dialogue: ${layer},${assTime(clip.startMs)},${assTime(clip.endMs)},Default,,0,0,0,,${override}${text}`;
}

export function subtitlesFile(timeline: Timeline) {
  const events = orderedTracks(timeline.tracks).flatMap((track) =>
    track.type === 'subtitle' && track.visible && !track.muted
      ? track.clips.map((clip) => event(clip, track.order, timeline))
      : [],
  );
  if (!events.length) return null;
  return [
    '[Script Info]',
    'ScriptType: v4.00+',
    `PlayResX: ${timeline.width}`,
    `PlayResY: ${timeline.height}`,
    'ScaledBorderAndShadow: yes',
    '',
    '[V4+ Styles]',
    'Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding',
    'Style: Default,sans-serif,24,&H00FFFFFF,&H00FFFFFF,&H00000000,&H00000000,0,0,0,0,100,100,0,0,1,2,0,2,0,0,0,1',
    '',
    '[Events]',
    'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text',
    ...events,
    '',
  ].join('\n');
}
