import { useState } from 'react';
import { Gamepad2, Play, Sparkles } from 'lucide-react';

interface GamesAppProps {
  onOpenNewWindow?: (appId: string, initialProps?: any) => void;
}

export default function GamesApp({ onOpenNewWindow }: GamesAppProps) {
  const [hoveredGame, setHoveredGame] = useState<string | null>(null);

  const games = [
    {
      id: 'zebrao',
      title: 'Zebrão: Reino da Quantidade',
      description: 'Uma incrível experiência arcade clássica, agora nativa no Trymon OS.',
      url: 'https://zebrao-reino-da-quantidade-game.vercel.app/',
      color: '#00ff88',
      image: 'linear-gradient(135deg, #0f3443 0%, #34e89e 100%)'
    },
    {
      id: 'sycamore-valley',
      title: 'Sycamore Valley',
      description: 'Explore os mistérios e a narrativa profunda deste vale.',
      url: 'https://sycamore-valley-game.vercel.app/',
      color: '#10b981',
      image: 'linear-gradient(135deg, #064e3b 0%, #34d399 100%)'
    },
    {
      id: 'over-mistake',
      title: 'Over Mistake Ploy',
      description: 'Desafios dinâmicos e decisões táticas em um ambiente envolvente.',
      url: 'https://over-mistake-ploy-game.vercel.app/',
      color: '#ef4444',
      image: 'linear-gradient(135deg, #450a0a 0%, #f87171 100%)'
    },
    {
      id: 'pandora',
      title: 'O Self de Pandora',
      description: 'Uma jornada introspectiva sobre identidade e mistério.',
      url: 'https://self-pandora-game.vercel.app/',
      color: '#8b5cf6',
      image: 'linear-gradient(135deg, #2e1065 0%, #a78bfa 100%)'
    },
    {
      id: 'whisper-rebuild',
      title: 'Whisper Valley Rebuild',
      description: 'Reconstrua a esperança e descubra os segredos do vale.',
      url: 'https://whisper-valley-rebuild.vercel.app/',
      color: '#f59e0b',
      image: 'linear-gradient(135deg, #78350f 0%, #fbbf24 100%)'
    }
  ];

  const launchGame = (url: string, title: string) => {
    if (onOpenNewWindow) {
      onOpenNewWindow('iframe-game', { url, title });
    }
  };

  return (
    <div style={{
      position: 'relative',
      height: '100%',
      width: '100%',
      background: 'linear-gradient(120deg, #0a0f1d 0%, #111827 100%)',
      color: '#fff',
      overflowY: 'auto',
      overflowX: 'hidden',
      fontFamily: 'Inter, system-ui, sans-serif'
    }}>
      {/* Background glow effects */}
      <div style={{
        position: 'absolute',
        top: '-10%',
        left: '-10%',
        width: '500px',
        height: '500px',
        background: 'radial-gradient(circle, rgba(0, 229, 255, 0.1) 0%, transparent 70%)',
        filter: 'blur(60px)',
        zIndex: 0,
        pointerEvents: 'none'
      }} />
      <div style={{
        position: 'absolute',
        bottom: '-10%',
        right: '-10%',
        width: '500px',
        height: '500px',
        background: 'radial-gradient(circle, rgba(0, 255, 136, 0.05) 0%, transparent 70%)',
        filter: 'blur(60px)',
        zIndex: 0,
        pointerEvents: 'none'
      }} />

      <div style={{ position: 'relative', zIndex: 1, padding: '40px' }}>
        {/* Header */}
        <div style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          marginBottom: '40px',
          borderBottom: '1px solid rgba(255,255,255,0.05)',
          paddingBottom: '20px'
        }}>
          <div>
            <h1 style={{ 
              display: 'flex', 
              alignItems: 'center', 
              gap: '12px', 
              margin: 0, 
              fontSize: '2rem',
              fontWeight: 800,
              background: 'linear-gradient(to right, #fff, #a5b4fc)',
              WebkitBackgroundClip: 'text',
              WebkitTextFillColor: 'transparent'
            }}>
              <Gamepad2 size={36} color="#a5b4fc" /> Central de Jogos
            </h1>
            <p style={{ margin: '10px 0 0 0', color: '#9ca3af', fontSize: '1rem', display: 'flex', alignItems: 'center', gap: '6px' }}>
              <Sparkles size={16} color="#fbbf24" /> Jogos instanciados via Iframe e Jogos feitos no Trymon OS
            </p>
          </div>
        </div>

        {/* Grid */}
        <div style={{ 
          display: 'grid', 
          gridTemplateColumns: 'repeat(auto-fill, minmax(300px, 1fr))', 
          gap: '30px' 
        }}>
          {games.map(game => {
            const isHovered = hoveredGame === game.id;
            return (
              <div 
                key={game.id}
                onMouseEnter={() => setHoveredGame(game.id)}
                onMouseLeave={() => setHoveredGame(null)}
                onClick={() => launchGame(game.url, game.title)}
                style={{
                  background: 'rgba(255, 255, 255, 0.03)',
                  backdropFilter: 'blur(10px)',
                  border: `1px solid ${isHovered ? game.color : 'rgba(255,255,255,0.1)'}`,
                  borderRadius: '16px',
                  overflow: 'hidden',
                  cursor: 'pointer',
                  transition: 'all 0.3s cubic-bezier(0.4, 0, 0.2, 1)',
                  transform: isHovered ? 'translateY(-5px) scale(1.02)' : 'translateY(0) scale(1)',
                  boxShadow: isHovered ? `0 20px 40px -10px ${game.color}30` : '0 10px 30px -10px rgba(0,0,0,0.5)',
                  display: 'flex',
                  flexDirection: 'column'
                }}
              >
                {/* Banner Img Placeholder - Reverted to static gradient to avoid audio overlap */}
                <div style={{
                  height: '140px',
                  width: '100%',
                  background: game.image,
                  position: 'relative',
                  overflow: 'hidden'
                }}>
                  <div style={{
                    position: 'absolute',
                    inset: 0,
                    background: isHovered ? 'rgba(0,0,0,0)' : 'rgba(0,0,0,0.3)',
                    transition: 'background 0.3s ease'
                  }} />
                </div>

                {/* Content */}
                <div style={{ padding: '20px', display: 'flex', flexDirection: 'column', flex: 1 }}>
                  <h3 style={{ margin: '0 0 8px 0', color: '#fff', fontSize: '1.25rem', fontWeight: 600 }}>
                    {game.title}
                  </h3>
                  <p style={{ margin: '0 0 20px 0', color: '#9ca3af', fontSize: '0.9rem', lineHeight: '1.5', flex: 1 }}>
                    {game.description}
                  </p>
                  
                  <button 
                    style={{
                      background: isHovered ? game.color : `${game.color}20`,
                      color: isHovered ? '#000' : game.color,
                      border: `1px solid ${game.color}`,
                      padding: '12px',
                      borderRadius: '8px',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      gap: '8px',
                      cursor: 'pointer',
                      fontWeight: 600,
                      fontSize: '1rem',
                      transition: 'all 0.2s ease',
                      width: '100%',
                      boxShadow: isHovered ? `0 0 20px ${game.color}50` : 'none'
                    }}
                  >
                    <Play size={18} fill={isHovered ? '#000' : 'none'} /> 
                    {isHovered ? 'Iniciar Agora' : 'Jogar'}
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
