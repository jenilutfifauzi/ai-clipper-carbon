import { VideoView } from "expo-video";
import { createContext, useContext } from "react";
import type { StyleProp, ViewStyle } from "react-native";

import type { NativeMedia } from "./nativeMedia";

/** The native stage's dp per output pixel: the web's `--scale` (ClipPreview sets it). */
export const StageScale = createContext(1 / 3);
export const useStageScale = () => useContext(StageScale);

/**
 * A player's picture, filling `style` (object-fill, as the web's videos). A TextureView, not a
 * SurfaceView, so that the view's filters (a Grade's approximation, Blur's blur) and opacity reach it.
 */
export function VideoSurface({ media, style }: { media: NativeMedia | null | undefined; style?: StyleProp<ViewStyle> }) {
  if (!media) return null;
  return <VideoView player={media.player} nativeControls={false} contentFit="fill" surfaceType="textureView" allowsPictureInPicture={false} pointerEvents="none" style={style} />;
}
