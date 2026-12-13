'use strict';

const UE = require('ue');
const { $ref, $unref } = require('puerts');

const assetName = path => String(path || '').trim().replace(/["']$/g, '').split(/[/.]/).at(-1);
const lineKey = value => String(value || '').trim().replace(/^["']|["']$/g, '').replace(/^Play_/i, '').toLowerCase();
let indexedTable;
let lines = new Map();

function getDialogueIndex(isValid) {
    const manager = UE.PBZBlueprintFunctionLibrary.GetEventPipelineManagerWithoutWorld();
    const table = isValid(manager) ? manager.GetLocTextDataTable() : undefined;
    if (!isValid(table)) return undefined;
    if (table !== indexedTable) {
        const tables = UE.DataTableFunctionLibrary;
        const out = $ref(UE.NewArray(UE.BuiltinName));
        tables.GetDataTableRowNames(table, out);
        const rows = $unref(out);
        const keys = tables.GetDataTableColumnAsString(table, 'Key');
        const audio = tables.GetDataTableColumnAsString(table, 'Audio');
        const speakers = tables.GetDataTableColumnAsString(table, 'Speaker');
        const subtitles = tables.GetDataTableColumnAsString(table, 'lang_zh_Hans');
        const next = new Map();
        for (let i = 0; i < rows.Num(); i++) {
            const audioName = audio.Num() === rows.Num() ? audio.Get(i) : '';
            const text = subtitles.Num() === rows.Num() ? subtitles.Get(i) : '';
            const speaker = speakers.Num() === rows.Num() ? speakers.Get(i) : '';
            const key = keys.Num() === rows.Num() ? keys.Get(i) : rows.Get(i);
            const line = { audioName, text, speaker, key };
            for (const candidate of [rows.Get(i), keys.Num() === rows.Num() ? keys.Get(i) : '', audioName]) {
                const alias = lineKey(assetName(candidate));
                if (alias && !next.has(alias)) next.set(alias, line);
            }
        }
        lines = next;
        indexedTable = table;
    }
    return lines;
}

// Read existing localization rows only. Opening a picker must not load sequence assets.
exports.getSceneTitles = function getSceneTitles(names, isValid) {
    const index = getDialogueIndex(isValid);
    const titles = new Map();
    const lookup = new Map(names.map(name => [name.toLowerCase().replace(/_/g, '-'), name]));
    for (const line of new Set(index?.values())) {
        const text = String(line.text || '').replace(/<[^>]*>/g, '').trim();
        if (!/[一-龥]/.test(text)) continue;
        for (const source of [line.key, line.audioName]) {
            const match = String(source).match(/(?:^|[^a-z0-9])(seq\d+(?:[-_]battle[-_](?:start|fail|ok)|-\d+|[-_]mask)?)(?=$|[^a-z0-9])/i);
            if (!match) continue;
            const id = match[1].toLowerCase().replace(/_/g, '-');
            const suffix = source.slice(match.index + match[0].length).match(/^_(\d+)(?:_|$)/);
            const name = (suffix && lookup.get(id + '-' + suffix[1])) || lookup.get(id);
            if (!name) continue;
            const title = /(?:^|[_-])(?:title|name)(?:$|[_-])/i.test(source);
            if (!title && (!line.audioName || titles.has(name))) continue;
            const phrase = text.split(/[，。！？、…\r\n]/).find(s => s.trim().length >= 3)?.trim();
            if (title && text.length <= 16) titles.set(name, text);
            else if (phrase && !titles.has(name)) titles.set(name, '「' + (phrase.length > 12 ? phrase.slice(0, 12) + '…' : phrase) + '」');
        }
    }
    return titles;
};

function findDialogueLine(index, path) {
    return index?.get(lineKey(assetName(path)));
}

exports.getDialogueIndex = getDialogueIndex;
exports.findDialogueLine = findDialogueLine;
function isDialogueAudioAllowed(path, culture) {
    if (/^(?:english\b|en(?:[-_]|$))/i.test(culture || '')) return false;
    const clipLanguage = path?.match(/\/(Chinese|Japanese)\//i)?.[1]?.toLowerCase();
    const audioLanguage = /^(?:chinese\b|zh(?:[-_]|$))/i.test(culture || '') ? 'chinese' :
        /^(?:japanese\b|ja(?:[-_]|$))/i.test(culture || '') ? 'japanese' : undefined;
    return !clipLanguage || !audioLanguage || clipLanguage === audioLanguage;
}

exports.isDialogueAudioAllowed = isDialogueAudioAllowed;

const seq134Path = '/Game/PBZContent/Sequencer/GenerateSequencer/Seq134/Seqs/Seq134.Seq134';
const chineseCulture = /^(?:chinese|zh)(?:[-_ ]|$)/i;
const cutsceneTimelines = new Map();

function* sequenceItems(list) {
    for (let i = 0; list && i < list.Num(); i++) yield list.Get(i);
}

function* sequenceTracks(sequence) {
    const scene = sequence.MovieScene;
    yield* sequenceItems(scene.Tracks);
    for (const binding of sequenceItems(scene.ObjectBindings)) yield* sequenceItems(binding.Tracks);
}

exports.inspectReplayAudioTracks = function inspectReplayAudioTracks(root, isValid, log) {
    const parameters = new Set();
    const events = new Set();
    const visited = new Set();
    function scan(sequence) {
        if (!isValid(sequence) || !isValid(sequence.MovieScene) || visited.has(sequence) || visited.size >= 96) return;
        visited.add(sequence);
        for (const track of sequenceTracks(sequence)) {
            if (!isValid(track)) continue;
            const type = track.GetClass().GetName();
            const nested = /SubTrack|CinematicShotTrack/.test(type);
            const parameterTrack = type.includes('WwiseGameParameterTrack');
            const eventTrack = type.includes('AkAudioEventTrack');
            if (!nested && !parameterTrack && !eventTrack) continue;
            for (const section of sequenceItems(track.Sections)) {
                if (!isValid(section) || section.IsActive?.() === false) continue;
                if (nested) {
                    scan(section.GetSequence?.() || section.SubSequence);
                } else if (parameterTrack) {
                    if (isValid(section.GameParameter)) parameters.add(section.GameParameter);
                } else if (isValid(section.Event)) {
                    const name = section.Event.GetName();
                    if (/^(?:mus|music|bgm)[_-]|(?:mix|duck|mute|snapshot|filter|sine20k)/i.test(name)) {
                        events.add(name + (section.StopAtSectionEnd === false ? ' (continues past section)' : ''));
                    }
                }
            }
        }
    }
    scan(root);
    log(`${root.GetName()} music and mix events: ${[...events].slice(0, 24).join(', ') || '(none found)'}`);
    log(`${root.GetName()} authored Wwise parameters: ${[...parameters].map(asset => asset.GetName()).join(', ') || '(none found)'}`);
    return parameters;
};

function readCutsceneTimeline(path, isValid, log) {
    const root = UE.Object.Load(path);
    if (!isValid(root) || !isValid(root.MovieScene)) throw new Error('过场主时间轴不可用');
    const time = UE.MovieSceneSectionExtensions;
    const shots = new Map();
    const index = getDialogueIndex(isValid);
    const cues = [];
    const nativeVoices = [];
    const music = [];
    const visited = new Set();
    const auditEyeShot = root.GetName() === 'Seq001-1';
    const lateAudio = new Set();
    const isEyeShotTime = (start, end) => start < 50.4 && end >= 45;

    function matchesCulture(set) {
        for (let i = 0; i < (set?.GetMaxIndex?.() ?? 0); i++) {
            if (set.IsValidIndex(i) && chineseCulture.test(set.Get(i))) return true;
        }
        return false;
    }

    function inspect(sequence, origin, speed, lower, upper) {
        if (!isValid(sequence) || !isValid(sequence.MovieScene) || visited.size >= 96) return;
        const visitKey = UE.KismetSystemLibrary.GetPathName(sequence) + '@' + origin;
        if (visited.has(visitKey)) return;
        visited.add(visitKey);
        for (const track of sequenceTracks(sequence)) {
            if (!isValid(track)) continue;
            const kind = track.GetClass().GetName();
            const subtitle = kind.includes('SubtitleTrack');
            const ak = kind.includes('AkAudioEventTrack');
            const audio = kind === 'MovieSceneAudioTrack';
            const media = auditEyeShot && kind.includes('MediaTrack');
            const event = auditEyeShot && kind.includes('MovieSceneEventTrack');
            const nested = /SubTrack|CinematicShotTrack/.test(kind);
            if (!subtitle && !ak && !audio && !nested && !media && !event) continue;
            const sections = audio ? track.AudioSections : media ? track.MediaSections : track.Sections;
            for (const section of sequenceItems(sections)) {
                if (!isValid(section) || section.IsActive?.() === false) continue;
                if (event) {
                    try {
                        const channel = section.EventChannel;
                        const rate = sequence.MovieScene.TickResolution;
                        if (!(rate.Numerator > 0)) continue;
                        for (let i = 0; i < (channel?.KeyTimes?.Num() ?? 0); i++) {
                            const when = origin + channel.KeyTimes.Get(i).Value * rate.Denominator / (rate.Numerator * speed);
                            if (when < lower || when >= upper || !isEyeShotTime(when, when)) continue;
                            const endpoint = channel.KeyValues?.Get(i)?.Ptrs?.Function;
                            lateAudio.add(`${sequence.GetName()} EventTrack ${isValid(endpoint) ? endpoint.GetName() : '(unresolved endpoint)'} @${when.toFixed(2)}s`);
                        }
                    } catch (error) { log(`Seq001-1 eye-shot event track: ${error}`); }
                    continue;
                }
                const rawStart = origin + time.GetStartFrameSeconds(section) / speed;
                const rawEnd = origin + time.GetEndFrameSeconds(section) / speed;
                const start = Math.max(rawStart, lower);
                const end = Math.min(rawEnd, upper);
                if (!(end > start)) continue;

                if (nested) {
                    const child = section.GetSequence?.() || section.SubSequence;
                    if (!isValid(child) || !isValid(child.MovieScene) || section.Parameters?.bCanLoop) continue;
                    const name = child.GetName();
                    if (sequence === root && /^cam\d/i.test(name)) shots.set(name, { start, end });
                    const rate = child.MovieScene.TickResolution;
                    const childSpeed = (section.timescale || 1) * speed;
                    if (!(rate.Numerator > 0 && childSpeed > 0)) continue;
                    const offset = (section.Parameters?.StartFrameOffset?.Value || 0) * rate.Denominator / rate.Numerator;
                    inspect(child, rawStart - offset / childSpeed, childSpeed, start, end);
                } else if (subtitle) {
                    const key = section.SubtitleText?.Key;
                    if (!key || matchesCulture(section.BlackCultureName)) continue;
                    const chinese = matchesCulture(section.WhiteCultureName);
                    if (section.WhiteCultureName?.Num?.() > 0 && !chinese) continue;
                    const line = findDialogueLine(index, key);
                    if (!line) continue;
                    const wantsVoice = section.DisplayAudio === true || Boolean(line.audioName);
                    cues.push({ line, start, end, wantsVoice, priority: Number(chinese) * 2 + Number(section.DisplayAudio === true) });
                } else {
                    const clip = ak ? section.Event : media ? section.MediaSource : section.Sound;
                    if (isValid(clip)) {
                        const name = clip.GetName();
                        if (auditEyeShot && isEyeShotTime(start, end)) {
                            const routing = media && !isValid(section.MediaSoundComponent) ? ' (no sound component)' : '';
                            lateAudio.add(`${sequence.GetName()} ${kind} ${name} @${start.toFixed(2)}-${end.toFixed(2)}s${routing}`);
                        }
                        if (!media) nativeVoices.push({ key: lineKey(name), start, end });
                        if (ak && (/^(?:Play_)?(?:Mus|Music|BGM)_/i.test(name) ||
                            /^SFX_Video_Common_Sine20k_VoAndMus$/i.test(name) ||
                            (auditEyeShot && /^SFX_Video_Seq001_1_S05$/i.test(name)))) {
                            music.push({ section, event: clip, name, start: start * 1000, end: end * 1000,
                                stopAtEnd: section.StopAtSectionEnd === true });
                        }
                    }
                }
            }
        }
    }

    inspect(root, 0, 1, -Infinity, Infinity);
    if (auditEyeShot) {
        log(`Seq001-1 eye-shot audio/trigger tracks (45-50.4s): ${[...lateAudio].slice(0, 24).join(' | ') || '(none found)'}`);
    }
    cues.sort((a, b) => a.start - b.start);
    const unique = [];
    for (const cue of cues) {
        const i = unique.findIndex(other => other.line.key === cue.line.key && other.end > cue.start && cue.end > other.start);
        if (i < 0) unique.push(cue);
        else if (cue.priority > unique[i].priority) unique[i] = cue;
    }
    log(root.GetName() + ' subtitle timeline: ' + unique.length + ' lines');
    return { name: root.GetName(), shots, cues: unique, nativeVoices, music };
}

function getCutsceneTimeline(path, isValid, log) {
    if (!cutsceneTimelines.has(path)) cutsceneTimelines.set(path, readCutsceneTimeline(path, isValid, log));
    return cutsceneTimelines.get(path);
}

exports.getReplayMusicCues = (path, isValid, log) => getCutsceneTimeline(path, isValid, log).music;

exports.getSeq134Dialogue = function getSeq134Dialogue(name, isValid, log) {
    const seq134Timeline = getCutsceneTimeline(seq134Path, isValid, log);
    const shot = seq134Timeline.shots.get(name.split('_')[1]);
    if (!shot) return [];
    return seq134Timeline.cues.filter(cue => cue.start < shot.end && cue.end > shot.start &&
        (cue.line.speaker === 'Character_Main_1' || /(?:^|_)Hun(?:_|$)/i.test(cue.line.key))).map(cue => ({
        line: cue.line,
        start: 1000 * Math.max(0, cue.start - shot.start),
        end: 1000 * (Math.min(cue.end, shot.end) - shot.start),
        playVoice: cue.start >= shot.start - 0.001,
    })).sort((a, b) => a.start - b.start);
};

exports.getFullCutsceneSubtitles = function getFullCutsceneSubtitles(path, isValid, log, usesNativeVoice) {
    const { name: sequenceName, shots, cues, nativeVoices } = getCutsceneTimeline(path, isValid, log);
    if (sequenceName === 'Seq001-1' && shots.size) {
        const cuts = [...shots].sort((a, b) => a[1].start - b[1].start);
        log(`Seq001-1 shot boundaries: ${cuts.map(([name, time]) => `${name}@${time.start.toFixed(2)}s`).join(', ')}`);
    }
    const allowVoiceFallback = !usesNativeVoice || sequenceName === 'Seq006';
    const result = cues.filter(cue => cue.line.text || (allowVoiceFallback && cue.wantsVoice)).map(cue => {
        let playVoice = false;
        if (allowVoiceFallback && cue.wantsVoice) {
            const name = lineKey(assetName(cue.line.audioName));
            const key = lineKey(cue.line.key);
            playVoice = !nativeVoices.some(voice => voice.end > cue.start && voice.start < cue.end &&
                (voice.key === name || voice.key === key ||
                 /^(?:vo|voice|dialogue)_.*(?:mix|all|full|master)(?:_|$)/i.test(voice.key)));
        }
        return { line: cue.line, start: cue.start * 1000, end: cue.end * 1000, playVoice };
    }).sort((a, b) => a.start - b.start);
    if (!allowVoiceFallback) {
        log('Cutscene voice: native sequence session');
        return result;
    }
    const fallback = result.filter(cue => cue.playVoice);
    log(sequenceName + ' cutscene voice fallback: ' + fallback.length + ' of ' + result.length + ' lines ' +
        fallback.map(cue => cue.line.key + '@' + (cue.start / 1000).toFixed(2)).join(', '));
    return result;
};

exports.resolveDialogue = function resolveDialogue(path, isValid, log, knownLine) {
    const name = assetName(path || knownLine?.key);
    let line = knownLine;
    if (!line) {
        try { line = findDialogueLine(getDialogueIndex(isValid), path); }
        catch (error) { log(`subtitle lookup: ${error}`); }
    }
    const pipeline = UE.EventPipelineManager;
    let event;
    const culture = UE.AkGameplayStatics.GetCurrentAudioCulture();
    if (isDialogueAudioAllowed(path || line?.eventPath, culture)) {
        if (line?.eventPath) event = UE.Object.Load(line.eventPath);
        if (!isValid(event)) {
            for (const candidate of new Set([line?.audioName, name, `Play_${name}`])) {
                if (!candidate) continue;
                event = pipeline.GetAKByString(candidate);
                if (isValid(event)) break;
            }
        }
    }
    return { event, text: line?.text?.trim() || '' };
};

exports.startDialogue = function startDialogue(game, player, dialogue, isValid, playback, log, fullCutscene = false) {
    if (isValid(dialogue.event)) {
        try {
            const onEnd = type => {
                if (type === undefined || type === UE.EAkCallbackType.EndOfEvent) playback.voiceEnded = true;
            };
            const audio = fullCutscene
                ? UE.SubsystemBlueprintLibrary.GetWorldSubsystem(game, UE.PBZSoundFXSubsystem.StaticClass())
                : undefined;
            if (isValid(audio)) {
                const eventName = dialogue.event.GetName();
                const id = audio.PBZPostEventGlobalWithDuration(dialogue.event, onEnd);
                if (id > 0) {
                    playback.stopVoice = () => { if (isValid(audio)) audio.PBZStopPlayingID(id, 0.03); };
                    playback.pauseVoice = value => {
                        if (!isValid(audio) || playback.voiceEnded) return;
                        if (value) audio.PBZPausePlayingID(id, 0);
                        else audio.PBZResumePlayingID(id, 0);
                    };
                    playback.checkVoiceAt = Date.now() + 350;
                    playback.checkVoice = () => {
                        if (playback.voiceEnded) {
                            log(`Cutscene voice ended before position check: ${eventName}, id=${id}`);
                        } else if (isValid(audio)) {
                            const position = $ref(0);
                            const available = audio.GetPlayingIDPositionMs(id, position);
                            log(`Cutscene voice position: ${eventName}, id=${id}, position=${available ? $unref(position) + 'ms' : 'unavailable'}`);
                        }
                    };
                }
                const duration = audio.GetVoiceDurationForCurrentLanguage?.(eventName);
                log(`Cutscene global voice: ${eventName}, id=${id}, voice duration=${duration}`);
            } else {
                const id = dialogue.event.PostOnActor(player, onEnd, 1, true);
                if (id > 0) playback.stopVoice = () => {
                    if (!isValid(dialogue.event)) return;
                    dialogue.event.ExecuteAction(UE.AkActionOnEventType.Stop, isValid(player) ? player : null,
                        id, 30, UE.EAkCurveInterpolation.Linear);
                };
            }
        } catch (error) { log(`voice playback: ${error}`); }
    }
    if (!dialogue.text) return;
    const viewport = UE.SubsystemBlueprintLibrary.GetEngineSubsystem(UE.GameViewportSubsystem.StaticClass());
    if (!isValid(viewport)) return;
    const subtitle = new UE.TextBlock(game);
    subtitle.SetText(UE.KismetTextLibrary.Conv_StringToText(dialogue.text));
    subtitle.SetJustification(UE.ETextJustify.Center);
    subtitle.SetAutoWrapText(true);
    subtitle.SetVisibility(UE.ESlateVisibility.HitTestInvisible);
    const shadow = new UE.LinearColor();
    shadow.A = 1;
    subtitle.SetShadowColorAndOpacity(shadow);
    const offset = new UE.Vector2D();
    offset.X = 2;
    offset.Y = 2;
    subtitle.SetShadowOffset(offset);
    const minimum = new UE.Vector2D();
    minimum.X = 0.15;
    minimum.Y = 1;
    const maximum = new UE.Vector2D();
    maximum.X = 0.85;
    maximum.Y = 1;
    const anchors = new UE.Anchors();
    anchors.Minimum = minimum;
    anchors.Maximum = maximum;
    const margins = new UE.Margin();
    margins.Top = -125;
    margins.Bottom = 76;
    const slot = new UE.GameViewportWidgetSlot();
    slot.Anchors = anchors;
    slot.Offsets = margins;
    slot.ZOrder = 1000002;
    slot.bAutoRemoveOnWorldRemoved = true;
    if (viewport.AddWidget(subtitle, slot)) playback.hideSubtitle = () => {
        if (isValid(viewport) && isValid(subtitle)) viewport.RemoveWidget(subtitle);
    };
};
