export const stremioConnector = 'stremio_tv';
export const stremioPlayTool = 'mcp_stremio_tv_play_movie';

export function movieTvRequest(text) {
  const match = /^\s*(?:please\s+)?(?:play|cast|put on)\s+(?:the movie\s+)?(.+?)\s+(?:on|to)\s+(?:my|the)\s+(?:samsung\s+)?tv[.!?]*\s*$/i.exec(text);
  if (!match || match[1].length > 150) return null;
  const withYear = /^(.*?)\s+\(?((?:18|19|20|21)\d{2})\)?$/.exec(match[1]);
  return withYear ? {title:withYear[1],year:Number(withYear[2])} : {title:match[1]};
}

export function desktopMovieTool(tools) {
  const tool = tools.find(item => item.server === stremioConnector && item.definition.function.name === stremioPlayTool);
  if (!tool) return [];
  return [{...tool, async run(args, signal) {
    const output = await tool.run(args,signal);
    const result = JSON.parse(output.data.result);
    const title = result.movie ? `${result.movie.title} (${result.movie.year ?? 'year unknown'})` : args.title;
    const converting = result.conversionReason ? ` Stremio has to convert it on this PC (${result.conversionReason}), so it may take a while to start.` : '';
    const messages = {
      preparing: () => `Getting ${title} ready for ${result.device} in ${result.selection?.resolution || 'the selected quality'}. The TV will play the original file; Stremio is downloading its start and end first, which can take a minute or two.`,
      cast_requested: () => `Stremio sent ${title} to ${result.device} in ${result.selection?.resolution || 'the selected quality'}. The TV may still be loading.${converting}${result.warning ? ` ${result.warning}` : ''}`,
      needs_title_confirmation: () => `Which movie did you mean? Try the exact title and year: ${result.choices.map(movie => `${movie.title} (${movie.year ?? '?'})`).join(', ')}.`,
      movie_not_found: () => `I couldn't find ${title}. Try its exact title and release year.`,
      needs_device_selection: () => 'Stremio found multiple or differently named receivers. Check the preferred TV in the Stremio connector settings.',
      no_cast_receiver: () => 'Stremio could not see a TV receiver. Check that Stremio Desktop and the TV are on the same network.',
      no_playable_stream: () => `Stremio found no ready English stream for ${title} that met your quality preferences.`
    };
    return {data:result,final:messages[result.status]?.() || 'Check playback status in Stremio.'};
  }}];
}
