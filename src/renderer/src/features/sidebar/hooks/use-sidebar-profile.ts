import { useBlobUrl, useQuery } from '@/services';

export function useSidebarProfile() {
  const { data: user } = useQuery('profile.get', {});
  const photo = useBlobUrl(user?.avatarUrl);
  return { user, photo: photo.url };
}
