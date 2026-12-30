import { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  ArrowLeft,
  BookOpen,
  Keyboard,
  Lightbulb,
  Loader2,
  Maximize2,
  Minimize2,
  Mouse,
  Smartphone,
  Target,
  ThumbsDown,
  ThumbsUp,
} from 'lucide-react';
import type { GameRecord } from '../types/game';
import { GameThumbnail } from './GameThumbnail';
import { fetchGameReactionTotals, submitGameReaction } from '../lib/supabase';

interface GamePlayerOverlayProps {
  game: GameRecord;
  recommendations: GameRecord[];
  onPlayRecommendation: (game: GameRecord) => void;
  onClose: () => void;
}

function injectBaseHref(html: string, baseDirUrl: string): string {
  const safeBase = baseDirUrl.replace(/&/g, '&amp;').replace(/"/g, '&quot;');
  const baseTag = `<base href="${safeBase}">`;

  // Vite builds often emit root-relative resource URLs (/assets/...). A base
  // tag alone cannot fix leading slashes, so redirect HTML resource attributes
  // into this game's own folder in Supabase Storage.
  const htmlWithStoragePaths = html.replace(
    /<(script|link|img|source|video|audio)\b([^>]*?)\b(src|href|poster)=(['"])(\/[^'"]*)\4([^>]*)>/gi,
    (tag, element, before, attribute, quote, value, after) => {
      if (value.startsWith('//')) return tag;
      return `<${element}${before}${attribute}=${quote}${safeBase}${value.slice(1)}${quote}${after}>`;
    }
  );

  const svgFallbackScript = `<script data-playaura-svg-fix="true">
(function() {
  window.addEventListener('error', function(e) {
    var t = e.target;
    if (!t || t.tagName !== 'IMG' || t.dataset.svgFixed) return;
    var src = t.src || '';
    if (!/\\.svg(?:\\?|#|$)/i.test(src)) return;
    t.dataset.svgFixed = '1';
    fetch(src).then(function(r) { return r.text(); }).then(function(txt) {
      if (txt.indexOf('<svg') === -1) return;
      t.src = URL.createObjectURL(new Blob([txt], { type: 'image/svg+xml' }));
    }).catch(function() {});
  }, true);
})();
</script>`;
  const headInjection = `${baseTag}\n${svgFallbackScript}`;
  let preparedHtml = htmlWithStoragePaths;

  // Replace a build-time base such as href="/"; it is not valid for a
  // per-game folder hosted in Supabase Storage.
  if (/<base\b[^>]*>/i.test(preparedHtml)) {
    preparedHtml = preparedHtml.replace(/<base\b[^>]*>/i, `${baseTag}\n${svgFallbackScript}`);
  } else if (/<head\b[^>]*>/i.test(preparedHtml)) {
    preparedHtml = preparedHtml.replace(/<head\b[^>]*>/i, (match) => `${match}\n${headInjection}`);
  } else if (/<html\b[^>]*>/i.test(preparedHtml)) {
    preparedHtml = preparedHtml.replace(/<html\b[^>]*>/i, (match) => `${match}\n<head>${headInjection}</head>`);
  } else {
    preparedHtml = `<head>${headInjection}</head>\n${preparedHtml}`;
  }
  return preparedHtml;
}

export function GamePlayerOverlay({
  game,
  recommendations,
  onPlayRecommendation,
  onClose,
}: GamePlayerOverlayProps) {
  const stageRef = useRef<HTMLDivElement>(null);
  const sectionRef = useRef<HTMLElement>(null);
  const closedOnceRef = useRef(false);
  const [reloadKey] = useState(0);
  const [mobileGameStarted, setMobileGameStarted] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [isExpandedFallback, setIsExpandedFallback] = useState(false);
  const [reactionCounts, setReactionCounts] = useState({ likes: 0, unlikes: 0 });
  const [reactionBusy, setReactionBusy] = useState(false);
  const [reactionError, setReactionError] = useState<string | null>(null);

  const [resolvedSrcDoc, setResolvedSrcDoc] = useState<string | undefined>(game.gameSrcDoc);
  const [resolvedSrcUrl, setResolvedSrcUrl] = useState<string | undefined>(
    game.gameSrcDoc ? undefined : game.gameEntryUrl
  );
  const [loadingEntry, setLoadingEntry] = useState(false);
  const [entryError, setEntryError] = useState<string | null>(null);

  useEffect(() => {
    closedOnceRef.current = false;
    setMobileGameStarted(false);
    setReactionError(null);
    fetchGameReactionTotals(game.id).then(setReactionCounts).catch(() => {});
  }, [game.id]);

  const handleSafeClose = useCallback(() => {
    if (closedOnceRef.current) return;
    closedOnceRef.current = true;
    if (document.fullscreenElement) {
      void document.exitFullscreen().catch(() => {});
    }
    setIsExpandedFallback(false);
    onClose();
  }, [onClose]);

  useEffect(() => {
    let cancelled = false;

    // Local pre-publish ZIP preview already provides self-contained srcDoc
    if (game.gameSrcDoc) {
      setResolvedSrcDoc(game.gameSrcDoc);
      setResolvedSrcUrl(undefined);
      setLoadingEntry(false);
      setEntryError(null);
      return;
    }

    const entryUrl = game.gameEntryUrl?.trim();
    if (!entryUrl) {
      setResolvedSrcDoc(undefined);
      setResolvedSrcUrl(undefined);
      setLoadingEntry(false);
      setEntryError('This game does not have a playable entry URL.');
      return;
    }

    // Verify hosted entry HTML: if storage serves HTML as text/plain (e.g. Supabase Storage),
    // fetch the HTML text and render via srcDoc with <base href="..."> pointing to the folder
    // in storage so all relative assets (images, scripts, CSS, audio, JSON) resolve natively.
    setLoadingEntry(true);
    setEntryError(null);
    setResolvedSrcDoc(undefined);
    setResolvedSrcUrl(undefined);

    (async () => {
      try {
        const res = await fetch(entryUrl, { method: 'GET', mode: 'cors' });
        if (!res.ok) {
          throw new Error(`Could not load game entry (${res.status}).`);
        }

        // Always render the fetched HTML through srcDoc with a game-folder base URL.
        // Storage may correctly return text/html while the game's built HTML still contains
        // root-relative /assets/... paths. Loading that URL directly makes those paths resolve
        // against the Play Aura origin instead of this game's storage folder, causing a blank game.
        const htmlText = await res.text();
        const baseDirUrl = entryUrl.slice(0, entryUrl.lastIndexOf('/') + 1);
        const preparedHtml = injectBaseHref(htmlText, baseDirUrl);

        if (!cancelled) {
          setResolvedSrcDoc(preparedHtml);
          setResolvedSrcUrl(undefined);
          setLoadingEntry(false);
        }
      } catch (err) {
        // Fallback to direct iframe URL if CORS check is blocked on a third-party static host
        if (!cancelled) {
          setResolvedSrcDoc(undefined);
          setResolvedSrcUrl(entryUrl);
          setLoadingEntry(false);
          if (err instanceof Error && err.message.includes('Could not load game entry')) {
            setEntryError(err.message);
          }
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [game.gameEntryUrl, game.gameSrcDoc, reloadKey]);

  // Only lock body scroll while temporary CSS fallback fullscreen is active.
  useEffect(() => {
    if (!isExpandedFallback) return;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = prevOverflow;
    };
  }, [isExpandedFallback]);

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      if (document.fullscreenElement) return;
      if (mobileGameStarted) {
        setMobileGameStarted(false);
        return;
      }
      if (isExpandedFallback) {
        setIsExpandedFallback(false);
        return;
      }
      handleSafeClose();
    };

    const handleFullscreenChange = () => {
      const fullscreenActive = Boolean(document.fullscreenElement);
      setIsFullscreen(fullscreenActive);
      if (!fullscreenActive && mobileGameStarted) {
        setMobileGameStarted(false);
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    document.addEventListener('fullscreenchange', handleFullscreenChange);

    return () => {
      window.removeEventListener('keydown', handleKeyDown);
      document.removeEventListener('fullscreenchange', handleFullscreenChange);
    };
  }, [handleSafeClose, isExpandedFallback, mobileGameStarted]);

  const handleMobileGameStart = () => {
    setMobileGameStarted(true);
    const section = sectionRef.current;
    if (section && !document.fullscreenElement && typeof section.requestFullscreen === 'function') {
      void section.requestFullscreen().catch(() => {
        // Keep the existing CSS immersive layout when browser fullscreen is unavailable.
      });
    }
  };

  const toggleFullscreen = async () => {
    const el = stageRef.current;
    if (!el) return;

    if (document.fullscreenElement) {
      await document.exitFullscreen().catch(() => {});
      setIsExpandedFallback(false);
      return;
    }

    if (isExpandedFallback) {
      setIsExpandedFallback(false);
      return;
    }

    if (el.requestFullscreen) {
      try {
        await el.requestFullscreen();
        return;
      } catch {
        // Fallback maximize within viewport for iOS / restricted browsers
      }
    }
    setIsExpandedFallback(true);
  };

  const activeMax = isFullscreen || isExpandedFallback;

  const descriptionText = game.description?.trim() || '';
  const howToPlayText = game.howToPlay?.trim() || '';
  const objectiveText = game.objective?.trim() || '';
  const keyboardControlsText = game.keyboardControls?.trim() || '';
  const mouseControlsText = game.mouseControls?.trim() || '';
  const touchControlsText = game.touchControls?.trim() || '';
  const tipsText = game.tips?.trim() || '';

  const hasControls = Boolean(keyboardControlsText || mouseControlsText || touchControlsText);
  const hasAnyInfo = Boolean(
    descriptionText || howToPlayText || objectiveText || hasControls || tipsText
  );

  const recommendationGames = recommendations.filter((item) => item.id !== game.id);

  return (
    <section
      ref={sectionRef}
      aria-label={`${game.title} game player`}
      className={`game-player-section w-full max-w-[1440px] mx-auto px-1 sm:px-4 lg:px-6 pt-2 sm:pt-5 pb-8 sm:pb-10 ${mobileGameStarted ? "mobile-game-started" : "mobile-game-preview"}`}
    >
      <button
        type="button"
        onClick={handleSafeClose}
        aria-label="Back to games"
        className="game-player-back-button fixed top-3 left-3 sm:top-4 sm:left-4 z-40 inline-flex items-center justify-center w-10 h-10 rounded-full bg-white/95 border-2 border-[#CBE7FA] text-[#2B3445] hover:bg-[#D8F3E5] bubble-shadow cursor-pointer"
      >
        <ArrowLeft className="w-5 h-5" aria-hidden="true" />
      </button>

      {/* Game viewport with compact recommendations on both sides */}
      <div className="game-player-layout w-full max-w-none mx-auto grid grid-cols-1 sm:grid-cols-[clamp(80px,8vw,128px)_minmax(0,1fr)_clamp(80px,8vw,128px)] gap-2 sm:gap-3 items-start">
        <aside aria-label="Recommended games left" className="hidden sm:flex flex-col gap-2 content-start pt-12 sm:pt-14">
          {recommendationGames.map((item, index) => (
            <button key={'left-' + item.id} type="button" onClick={() => onPlayRecommendation(item)} title={item.title} aria-label={'Play ' + item.title} className="w-full min-w-0 rounded-lg sm:rounded-xl border border-[#CBE7FA] bg-white p-1 sm:p-1.5 flex flex-col items-center gap-1 hover:bg-[#EAF7FF] cursor-pointer">
              <div className="w-full aspect-[4/3] overflow-hidden rounded-md bg-[#FAF5E8]">
                <GameThumbnail src={item.thumbnailUrl} alt="" title={item.title} compact loading={index < 3 ? 'eager' : 'lazy'} imgClassName="w-full h-full object-cover" />
              </div>
              <span className="w-full text-[9px] sm:text-[10px] text-center font-bold leading-tight text-[#2B3445] line-clamp-2">{item.title}</span>
            </button>
          ))}
        </aside>
        <div className="min-w-0 w-full">
        <div className="mobile-game-preview-card">
          <div className="mobile-game-thumbnail">
            <GameThumbnail src={game.thumbnailUrl} alt={game.title + " thumbnail"} title={game.title} imgClassName="w-full h-full object-cover" />
            <button type="button" onClick={handleMobileGameStart} aria-label={'Play ' + game.title} className="mobile-game-play-button">
              <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 5v14l11-7z" fill="currentColor" /></svg>
            </button>
          </div>
          <h2 className="mobile-game-title">{game.title}</h2>
        </div>
        <div
          ref={stageRef}
          className={
            isExpandedFallback
              ? 'game-player-stage fixed inset-1 sm:inset-2 z-50 rounded-[20px] sm:rounded-[24px] bg-[#FFFDF6] border-3 sm:border-4 border-[#BFEAD6] overflow-hidden flex flex-col bubble-shadow'
              : isFullscreen
                ? 'game-player-stage w-screen h-screen bg-[#FFFDF6] overflow-hidden flex flex-col'
                : 'game-player-stage w-full max-w-full lg:max-w-none lg:w-full lg:h-[calc(100dvh-72px)] lg:aspect-auto rounded-[16px] sm:rounded-[24px] bg-[#FFFDF6] border-2 sm:border-3 border-[#CBE7FA] overflow-hidden bubble-shadow flex flex-col mx-auto'
          }
        >
          {activeMax && (
            <div className="flex items-center justify-between px-4 py-2 bg-[#FFFDF6] border-b border-[#EAE3CE] shrink-0">
              <span className="font-display font-bold text-[#2B3445] truncate pr-3">{game.title}</span>
              <button
                type="button"
                onClick={toggleFullscreen}
                className="rounded-full bg-[#D8F3E5] hover:bg-[#BFEAD6] text-[#1D6B52] px-3.5 py-1.5 text-xs font-bold whitespace-nowrap cursor-pointer"
              >
                Exit Fullscreen
              </button>
            </div>
          )}
  
          <div
            className={
              activeMax
                ? 'w-full flex-1 min-h-0 bg-[#FFFDF6] relative'
                : 'game-player-viewport game-viewport-frame w-full max-w-[min(100%,calc((100dvh-112px)*9/16))] aspect-[9/16] sm:max-w-full sm:aspect-video lg:aspect-auto lg:h-full lg:max-h-full bg-[#FFFDF6] relative mx-auto'
            }
          >
            {loadingEntry ? (
              <div className="w-full h-full flex flex-col items-center justify-center gap-3 text-sm font-bold text-[#1E5B8A]">
                <Loader2 className="w-7 h-7 animate-spin" aria-hidden="true" />
                <span>Loading game files...</span>
              </div>
            ) : entryError ? (
              <div className="w-full h-full flex flex-col items-center justify-center gap-3 p-6 text-center">
                <AlertCircle className="w-8 h-8 text-[#4B3D8F]" aria-hidden="true" />
                <p className="font-display text-lg font-bold text-[#2B3445]">
                  Unable to start game
                </p>
                <p className="text-sm text-[#202124] max-w-md">{entryError}</p>
              </div>
            ) : (
              <iframe
                key={`${game.id}-${reloadKey}`}
                src={resolvedSrcDoc ? undefined : resolvedSrcUrl}
                srcDoc={resolvedSrcDoc}
                title={game.title}
                sandbox="allow-scripts allow-same-origin allow-pointer-lock"
                allow="fullscreen"
                className="w-full h-full border-0 block"
              />
            )}
          </div>
        </div>
        <div className="flex flex-wrap items-center justify-center gap-3 py-3 sm:py-4">
          <button type="button" onClick={() => void toggleFullscreen()} aria-label={activeMax ? "Exit fullscreen" : "Fullscreen"} className="bubble-button inline-flex items-center gap-2 rounded-full bg-[#D8F3E5] hover:bg-[#BFEAD6] text-[#1D6B52] px-5 py-2.5 text-sm font-bold cursor-pointer">
            {activeMax ? <Minimize2 className="w-4 h-4" /> : <Maximize2 className="w-4 h-4" />}
            <span>{activeMax ? "Exit Fullscreen" : "Fullscreen"}</span>
          </button>
          <button type="button" disabled={reactionBusy} onClick={async () => { setReactionBusy(true); setReactionError(null); try { setReactionCounts(await submitGameReaction(game.id, "like")); } catch (e) { setReactionError(e instanceof Error ? e.message : "Could not save reaction."); } finally { setReactionBusy(false); } }} className="bubble-button inline-flex items-center gap-2 rounded-full bg-[#E4F5EA] hover:bg-[#D0EEDC] text-[#1D6B52] px-5 py-2.5 text-sm font-bold disabled:opacity-50 cursor-pointer">
            <ThumbsUp className="w-4 h-4" /><span>Like</span><span className="tabular-nums">{reactionCounts.likes}</span>
          </button>
          <button type="button" disabled={reactionBusy} onClick={async () => { setReactionBusy(true); setReactionError(null); try { setReactionCounts(await submitGameReaction(game.id, "unlike")); } catch (e) { setReactionError(e instanceof Error ? e.message : "Could not save reaction."); } finally { setReactionBusy(false); } }} className="bubble-button inline-flex items-center gap-2 rounded-full bg-[#FCE8E8] hover:bg-[#F8DADA] text-[#9B3F4A] px-5 py-2.5 text-sm font-bold disabled:opacity-50 cursor-pointer">
            <ThumbsDown className="w-4 h-4" /><span>Unlike</span><span className="tabular-nums">{reactionCounts.unlikes}</span>
          </button>
        </div>
        {reactionError && <p role="status" className="text-center text-xs text-[#9B3F4A] pb-2">{reactionError}</p>}
        </div>
        <aside aria-label="Recommended games right" className="hidden sm:flex flex-col gap-2 content-start pt-12 sm:pt-14">
          {recommendationGames.map((item, index) => (
            <button key={'right-' + item.id} type="button" onClick={() => onPlayRecommendation(item)} title={item.title} aria-label={'Play ' + item.title} className="w-full min-w-0 rounded-lg sm:rounded-xl border border-[#CBE7FA] bg-white p-1 sm:p-1.5 flex flex-col items-center gap-1 hover:bg-[#EAF7FF] cursor-pointer">
              <div className="w-full aspect-[4/3] overflow-hidden rounded-md bg-[#FAF5E8]">
                <GameThumbnail src={item.thumbnailUrl} alt="" title={item.title} compact loading={index < 3 ? 'eager' : 'lazy'} imgClassName="w-full h-full object-cover" />
              </div>
              <span className="w-full text-[9px] sm:text-[10px] text-center font-bold leading-tight text-[#2B3445] line-clamp-2">{item.title}</span>
            </button>
          ))}
        </aside>
      </div>

      {recommendationGames.length > 0 && (
        <section aria-label="More games to play" className="sm:hidden mt-4 px-1">
          <h3 className="font-display text-lg font-bold text-[#2B3445] mb-2">More Games to Play</h3>
          <div className="flex gap-3 overflow-x-auto pb-2 snap-x snap-mandatory" style={{ scrollbarWidth: 'thin' }}>
            {recommendationGames.map((item, index) => (
              <button key={'mobile-' + item.id} type="button" onClick={() => onPlayRecommendation(item)} title={item.title} aria-label={'Play ' + item.title} className="w-[112px] min-w-[112px] snap-start rounded-xl border border-[#CBE7FA] bg-white p-1.5 flex flex-col items-center gap-1 hover:bg-[#EAF7FF] cursor-pointer">
                <div className="w-full aspect-[4/3] overflow-hidden rounded-lg bg-[#FAF5E8]">
                  <GameThumbnail src={item.thumbnailUrl} alt="" title={item.title} compact loading={index < 4 ? 'eager' : 'lazy'} imgClassName="w-full h-full object-cover" />
                </div>
                <span className="w-full text-[11px] text-center font-bold leading-tight text-[#2B3445] line-clamp-2">{item.title}</span>
              </button>
            ))}
          </div>
        </section>
      )}

      {/* Separate Scrollable Game Information Section (only renders non-empty admin-provided sections) */}
      {hasAnyInfo && (
        <div className="game-player-information mt-3 sm:mt-8 w-full max-w-none mx-auto">
          <div className="rounded-2xl sm:rounded-[32px] bg-transparent border-0 p-3 sm:p-8 space-y-6">
            <div className="border-b border-[#EAE3CE] pb-4">
              <h3 className="font-display text-2xl sm:text-3xl font-bold text-[#2B3445] break-words">
                About {game.title}
              </h3>
            </div>

            {descriptionText && (
              <div className="space-y-2">
                <h4 className="font-display text-lg sm:text-xl font-bold text-[#2B3445] flex items-center gap-2">
                  <BookOpen className="w-5 h-5 text-[#1E5B8A] shrink-0" aria-hidden="true" />
                  <span>Description</span>
                </h4>
                <p className="text-base sm:text-lg text-[#202124] leading-relaxed whitespace-pre-line break-words">
                  {descriptionText}
                </p>
              </div>
            )}

            {(howToPlayText || objectiveText) && (
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4 sm:gap-5">
                {howToPlayText && (
                  <div className="rounded-2xl bg-[#D8F3E5]/45 border border-[#BFEAD6] p-4 sm:p-5 space-y-2">
                    <h4 className="font-display text-lg font-bold text-[#1D6B52]">How to Play</h4>
                    <p className="text-base sm:text-lg text-[#2B3445] leading-relaxed whitespace-pre-line break-words">
                      {howToPlayText}
                    </p>
                  </div>
                )}

                {objectiveText && (
                  <div className="rounded-2xl bg-[#DDF0FC]/55 border border-[#CBE7FA] p-4 sm:p-5 space-y-2">
                    <h4 className="font-display text-lg font-bold text-[#202124] flex items-center gap-2">
                      <Target className="w-4 h-4 shrink-0" aria-hidden="true" />
                      <span>Game Objective</span>
                    </h4>
                    <p className="text-sm sm:text-base text-[#2B3445] leading-relaxed whitespace-pre-line break-words">
                      {objectiveText}
                    </p>
                  </div>
                )}
              </div>
            )}

            {hasControls && (
              <div className="space-y-3">
                <h4 className="font-display text-lg sm:text-xl font-bold text-[#2B3445]">
                  Controls
                </h4>
                <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                  {keyboardControlsText && (
                    <div className="rounded-2xl bg-[#FAF5E8] border border-[#EAE3CE] p-4 space-y-1.5">
                      <h5 className="font-display text-base font-bold text-[#202124] flex items-center gap-2">
                        <Keyboard className="w-4 h-4 text-[#4B3D8F] shrink-0" aria-hidden="true" />
                        <span>Keyboard Controls</span>
                      </h5>
                      <p className="text-base sm:text-lg text-[#202124] leading-relaxed whitespace-pre-line break-words">
                        {keyboardControlsText}
                      </p>
                    </div>
                  )}

                  {mouseControlsText && (
                    <div className="rounded-2xl bg-[#FAF5E8] border border-[#EAE3CE] p-4 space-y-1.5">
                      <h5 className="font-display text-base font-bold text-[#2B3445] flex items-center gap-2">
                        <Mouse className="w-4 h-4 text-[#1E5B8A] shrink-0" aria-hidden="true" />
                        <span>Mouse Controls</span>
                      </h5>
                      <p className="text-base sm:text-lg text-[#202124] leading-relaxed whitespace-pre-line break-words">
                        {mouseControlsText}
                      </p>
                    </div>
                  )}

                  {touchControlsText && (
                    <div className="rounded-2xl bg-[#FAF5E8] border border-[#EAE3CE] p-4 space-y-1.5">
                      <h5 className="font-display text-base font-bold text-[#2B3445] flex items-center gap-2">
                        <Smartphone className="w-4 h-4 text-[#1D6B52] shrink-0" aria-hidden="true" />
                        <span>Mobile Touch Controls</span>
                      </h5>
                      <p className="text-sm text-[#5A657A] leading-relaxed whitespace-pre-line break-words">
                        {touchControlsText}
                      </p>
                    </div>
                  )}
                </div>
              </div>
            )}

            {tipsText && (
              <div className="rounded-2xl bg-[#EAE5FA]/60 border border-[#DFD7F8] p-4 sm:p-5 space-y-2">
                <h4 className="font-display text-lg font-bold text-[#202124] flex items-center gap-2">
                  <Lightbulb className="w-4 h-4 shrink-0" aria-hidden="true" />
                  <span>Useful Tips</span>
                </h4>
                <p className="text-sm sm:text-base text-[#2B3445] leading-relaxed whitespace-pre-line break-words">
                  {tipsText}
                </p>
              </div>
            )}
          </div>
        </div>
      )}
    </section>
  );
}
