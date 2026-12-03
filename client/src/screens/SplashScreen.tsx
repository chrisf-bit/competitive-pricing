import { useEffect, useState } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { Plane, ChevronRight } from 'lucide-react';
import splashImage from '../assets/splash-dark.webp';

interface SplashScreenProps {
  onBegin: () => void;
  /** When the learner has saved progress, the primary button reads
   *  "Resume" instead of "Begin" so a return visit is unambiguous. */
  hasProgress?: boolean;
  /**
   * Full reset: wipes clearance status, round stars and profile from BOTH
   * localStorage and the LRS state document, then drops the learner at a
   * fresh start. Confirm-guarded. Reachable here (the first screen after
   * launch) so a fresh run can be started inside an LMS / SCORM Cloud
   * without clearing browser storage or using a new learner identity.
   */
  onReset?: () => void;
}

export function SplashScreen({ onBegin, onReset, hasProgress }: SplashScreenProps) {
  const [showBegin, setShowBegin] = useState(false);
  const [resetDone, setResetDone] = useState(false);
  const [confirmReset, setConfirmReset] = useState(false);

  useEffect(() => {
    const t = setTimeout(() => setShowBegin(true), 4000);
    return () => clearTimeout(t);
  }, []);

  return (
    <div
      style={{
        position: 'fixed',
        inset: 0,
        background: 'var(--brand-navy-dark)',
        // Scrollable flex container so the centered title/Begin/Reset group
        // stays reachable on a short (windowed / LMS iframe) viewport rather
        // than the Begin button dropping off the bottom.
        overflow: 'hidden auto',
        display: 'flex',
        flexDirection: 'column',
      }}
    >
      {/* Background image */}
      <motion.img
        src={splashImage}
        alt=""
        initial={{ opacity: 0, scale: 1.05 }}
        animate={{ opacity: 1, scale: 1 }}
        transition={{ duration: 0.5, ease: 'easeOut' }}
        style={{
          position: 'absolute',
          inset: 0,
          width: '100%',
          height: '100%',
          objectFit: 'cover',
          objectPosition: 'center',
        }}
      />

      {/* Soft vignette to lift the title and center piece off the image */}
      <div
        style={{
          position: 'absolute',
          inset: 0,
          background:
            'radial-gradient(ellipse at center, rgba(0,15,40,0.35) 0%, rgba(0,15,40,0.0) 55%, rgba(0,15,40,0.5) 100%)',
        }}
      />

      {/* Discreet build marker. Lets a returning learner (or Adriana)
          confirm at a glance whether a fresh launch picked up the new
          build rather than a cached old one. Deliberately low-contrast
          so it never competes with the title. Bump the string on each
          build the client should re-check (V5, V6, ...). */}
      <div
        style={{
          position: 'absolute',
          bottom: 10,
          right: 14,
          zIndex: 2,
          fontSize: 11,
          fontWeight: 600,
          letterSpacing: '0.08em',
          color: 'rgba(255,255,255,0.28)',
          userSelect: 'none',
          pointerEvents: 'none',
        }}
      >
        V10
      </div>

      {/* Centered content group: title + Begin/loader + Reset. In normal
          flow inside the scrollable flex root, centered via margin:auto so
          the whole group stays reachable (and scrolls) on a short viewport
          instead of each absolutely-positioned block falling off the edge. */}
      <div
        style={{
          position: 'relative',
          zIndex: 2,
          margin: 'auto',
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
          padding: '48px 0',
          width: '100%',
        }}
      >
      {/* Title block */}
      <div
        style={{
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
          textAlign: 'center',
          padding: '0 32px',
          width: '100%',
        }}
      >
        <motion.div
          initial={{ opacity: 0, y: 14 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ delay: 0.5, duration: 0.7, ease: 'easeOut' }}
          style={{
            fontSize: 'clamp(48px, 7vw, 88px)',
            fontWeight: 800,
            color: 'var(--white)',
            letterSpacing: '-0.03em',
            lineHeight: 1,
            textShadow: '0 4px 32px rgba(0,15,40,0.55)',
          }}
        >
          Rate Right
          <span
            style={{
              display: 'inline-block',
              width: '0.16em',
              height: '0.16em',
              background: 'var(--brand-yellow)',
              borderRadius: '50%',
              marginLeft: '0.06em',
              verticalAlign: 'super',
              marginTop: '-0.45em',
              boxShadow: '0 0 24px rgba(254, 186, 2, 0.5)',
            }}
          />
        </motion.div>

        <motion.div
          initial={{ opacity: 0, y: 8 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ delay: 0.95, duration: 0.7, ease: 'easeOut' }}
          style={{
            marginTop: 14,
            fontSize: 'clamp(13px, 1.3vw, 16px)',
            fontWeight: 500,
            color: 'rgba(255,255,255,0.78)',
            letterSpacing: '0.18em',
            textTransform: 'uppercase',
          }}
        >
          Competitive Pricing Simulation
        </motion.div>
      </div>

      {/* Loader / Begin slot - sits below the title and swaps from one to the other at 4s */}
      <div
        style={{
          zIndex: 3,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          minHeight: 200,
          marginTop: 'clamp(24px, 8vh, 90px)',
        }}
      >
        <AnimatePresence mode="wait">
          {showBegin ? (
            <motion.button
              key="begin"
              initial={{ opacity: 0, y: 6 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -4 }}
              transition={{ duration: 0.4, ease: 'easeOut' }}
              onClick={() => {
                // The Begin click is a user gesture, so this is the
                // one moment we can request fullscreen without browser
                // permission prompts. Swallow any error - some browsers
                // and embed contexts (iframes without allowfullscreen,
                // for example) reject it, and the sim still works
                // fine in a non-fullscreen window.
                try {
                  const el = document.documentElement;
                  if (el.requestFullscreen && !document.fullscreenElement) {
                    el.requestFullscreen().catch(() => {});
                  }
                } catch {
                  // ignore
                }
                onBegin();
              }}
              style={{
                background: 'var(--brand-yellow)',
                color: 'var(--brand-navy)',
                padding: '14px 36px',
                borderRadius: 'var(--radius-sm)',
                fontSize: 16,
                fontWeight: 700,
                display: 'flex',
                alignItems: 'center',
                gap: 8,
                border: 'none',
                cursor: 'pointer',
                boxShadow: '0 8px 24px rgba(254, 186, 2, 0.25)',
                transition: 'background 0.15s ease',
              }}
              onMouseEnter={(e) => {
                e.currentTarget.style.background = 'var(--brand-yellow-light)';
              }}
              onMouseLeave={(e) => {
                e.currentTarget.style.background = 'var(--brand-yellow)';
              }}
            >
              {hasProgress ? 'Resume' : 'Begin'}
              <ChevronRight size={18} />
            </motion.button>
          ) : (
            <motion.div
              key="loader"
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              transition={{ duration: 0.4, ease: 'easeOut' }}
            >
              <PlaneLoader />
            </motion.div>
          )}
        </AnimatePresence>
      </div>

      {/* Reset affordance - lets a tester/returning learner start a fresh
          run from inside an LMS. Discreet by design; confirm-guarded so a
          real learner can't wipe progress by accident. */}
      {onReset && showBegin && (
        <motion.div
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          transition={{ delay: 0.3, duration: 0.5 }}
          style={{ zIndex: 3, marginTop: 20, minHeight: 20 }}
        >
          {resetDone ? (
            <span style={{ fontSize: 12, color: 'rgba(255,255,255,0.5)' }}>
              Progress cleared - press Begin for a fresh start
            </span>
          ) : (
            <button
              onClick={() => {
                // Two-step in-app confirm (no window.confirm, which a
                // locked-down LMS iframe can suppress - returning false and
                // silently no-op'ing the reset).
                if (!confirmReset) {
                  setConfirmReset(true);
                  return;
                }
                onReset();
                setResetDone(true);
              }}
              style={{
                background: 'none',
                border: 'none',
                color: confirmReset ? 'var(--brand-yellow)' : 'rgba(255,255,255,0.55)',
                fontSize: 12.5,
                letterSpacing: '0.04em',
                textDecoration: 'underline',
                cursor: 'pointer',
              }}
            >
              {confirmReset ? 'Tap again to reset all progress' : 'Reset progress'}
            </button>
          )}
        </motion.div>
      )}

      </div>
    </div>
  );
}

/**
 * Plane sitting in the center of a 12-dot ring. The ring runs an
 * opacity-wave animation that travels clockwise around the plane.
 * Sized as a self-contained square; layout above positions it.
 */
function PlaneLoader() {
  const dotCount = 12;
  const radius = 56; // px from center of the loader square
  const cycleSeconds = 1.6;
  const size = 160;

  return (
    <div
      style={{
        position: 'relative',
        width: size,
        height: size,
        pointerEvents: 'none',
      }}
    >
      {/* Static centring wrapper for the bobbing plane (avoids framer-motion
          animate prop conflicting with our centring transform) */}
      <div
        style={{
          position: 'absolute',
          top: '50%',
          left: '50%',
          transform: 'translate(-50%, -50%)',
        }}
      >
        <motion.div
          animate={{ y: [-3, 3, -3] }}
          transition={{ duration: 2.6, repeat: Infinity, ease: 'easeInOut' }}
          style={{
            color: 'var(--brand-yellow)',
            filter: 'drop-shadow(0 4px 18px rgba(254, 186, 2, 0.5))',
          }}
        >
          <div style={{ transform: 'rotate(-12deg)', display: 'flex' }}>
            <Plane size={44} fill="currentColor" strokeWidth={1.4} />
          </div>
        </motion.div>
      </div>

      {/* Dot ring - wave of opacity travels clockwise around the plane */}
      {Array.from({ length: dotCount }).map((_, i) => {
        const angleRad = ((i / dotCount) * 2 - 0.5) * Math.PI; // start at top
        const x = Math.cos(angleRad) * radius;
        const y = Math.sin(angleRad) * radius;
        return (
          <motion.div
            key={i}
            animate={{ opacity: [0.18, 1, 0.18] }}
            transition={{
              duration: cycleSeconds,
              repeat: Infinity,
              delay: (i / dotCount) * cycleSeconds,
              ease: 'easeInOut',
            }}
            style={{
              position: 'absolute',
              top: `calc(50% + ${y}px - 3px)`,
              left: `calc(50% + ${x}px - 3px)`,
              width: 6,
              height: 6,
              borderRadius: '50%',
              background: 'rgba(255,255,255,0.9)',
              boxShadow: '0 0 8px rgba(255,255,255,0.4)',
            }}
          />
        );
      })}
    </div>
  );
}
