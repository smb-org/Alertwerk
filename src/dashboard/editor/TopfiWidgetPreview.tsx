interface TopfiWidgetPreviewProps {
  previewUrl?: string;
  subtitles: boolean;
}

export function TopfiWidgetPreview({ previewUrl, subtitles }: TopfiWidgetPreviewProps) {
  return <div className="topfi-widget-preview" data-topfi-widget-preview aria-hidden="true">
    {previewUrl
      ? <img className="topfi-preview-image" data-topfi-preview-image src={previewUrl} alt="" />
      : <span className="topfi-preview-avatar" data-topfi-preview-avatar />}
    <span className="topfi-preview-audio" aria-hidden="true"><i /><i /><i /><i /><i /></span>
    {subtitles && <span className="topfi-preview-subtitles" data-topfi-preview-subtitles>Beispiel-Untertitel</span>}
  </div>;
}
