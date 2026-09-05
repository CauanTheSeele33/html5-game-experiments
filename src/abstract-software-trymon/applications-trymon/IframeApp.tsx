
interface IframeAppProps {
  url: string;
}

export default function IframeApp({ url }: IframeAppProps) {
  return (
    <div style={{ width: '100%', height: '100%', background: '#fff' }}>
      <iframe 
        src={url} 
        style={{ width: '100%', height: '100%', border: 'none' }}
        title="Web App"
        sandbox="allow-scripts allow-same-origin allow-forms"
      />
    </div>
  );
}
