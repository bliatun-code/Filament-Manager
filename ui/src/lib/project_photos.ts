import type { PhotoCrop } from "./project_photo_crop";
import { repository, albumData } from "./project_repository";
import { planKey } from "./inventory_plate_plan";

export type Album = { scope: string; digest: string; revision: number; images: string[]; crops?: (PhotoCrop | null)[]; cover: number | null };
export type Albums = Map<string, Album>;

export async function albumsFor(scope: string): Promise<Albums> {
  return structuredClone((await repository(scope)).albums);
}

export async function saveAlbum(album: Album) {
  const { scope, digest, revision } = album;
  if (!planKey(scope, digest)) throw new Error("Invalid project");
  const db = await repository(scope);
  if ((db.albums.get(digest)?.revision ?? 0) !== revision) throw new Error("Album changed");
  const next = { ...album, revision: revision + 1 };
  await db.save([{ id: digest, album: albumData(next) }]);
  return next;
}

export function cropPhoto(album: Album, index: number, image: string, crop?: PhotoCrop): Album {
  if (!album.images[index]) throw new Error("Missing photo");
  const crops = album.images.map((_, i) => i === index ? crop ?? null : album.crops?.[i] ?? null);
  return { ...album, images: album.images.map((current, i) => i === index ? image : current),
    crops: crops.some(Boolean) ? crops : undefined };
}

export function removePhoto(album: Album, index: number): Album {
  const { cover } = album;
  return { ...album, images: album.images.filter((_, i) => i !== index),
    ...(album.crops && { crops: album.crops.filter((_, i) => i !== index) }),
    cover: cover == null || cover === index ? null : cover > index ? cover - 1 : cover };
}

export function albumCover(album?: Album) {
  return album?.cover != null ? album.images[album.cover] : undefined;
}

export async function projectAlbumFor(scope: string, digest: string): Promise<Album | undefined> {
  if (!planKey(scope, digest)) return;
  return structuredClone((await repository(scope)).albums.get(digest));
}
