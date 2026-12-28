import React from 'react';
import { act, create, type ReactTestInstance } from 'react-test-renderer';
import CreatorProfileScreen from '@/screens/Profile/CreatorProfileScreen';
import NFTDetailScreen from '@/screens/Marketplace/NFTDetailScreen';
import CollectionDetailScreen from '@/screens/Collections/CollectionDetailScreen';
import { submitReport, isContentHidden } from '@/src/services/moderation/report.service';
import apiClient from '@/lib/api/sample';

const mockGoBack = jest.fn();
const mockNavigate = jest.fn();
const mockShowSuccess = jest.fn();
const mockShowError = jest.fn();
let mockAuthState: { user: { id: string; walletAddress?: string } | null };
let mockRouteParams: Record<string, string>;
let mockNftDetail: any;

jest.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string) => key,
  }),
}));

jest.mock('@/src/hooks/useToast', () => ({
  useToast: () => ({
    showSuccess: mockShowSuccess,
    showError: mockShowError,
  }),
}));

jest.mock('@/src/services/moderation/report.service', () => ({
  REPORT_REASONS: [
    { value: 'spam', label: 'Spam or misleading content' },
    { value: 'copyright', label: 'Copyright or intellectual property' },
    { value: 'offensive', label: 'Offensive content' },
    { value: 'scam', label: 'Scam or fraud' },
    { value: 'other', label: 'Other' },
  ],
  submitReport: jest.fn(),
  isContentHidden: jest.fn(),
}));

jest.mock('@/stores/authStore', () => ({
  useAuthStore: () => mockAuthState,
}));

jest.mock('@/stores/socialStore', () => ({
  useSocialStore: () => ({
    isFollowing: () => false,
    getFollowCounts: () => ({ followers: 10, following: 5 }),
    getMutualFollowers: () => [],
    getUserActivity: () => [],
    followUser: jest.fn(),
    unfollowUser: jest.fn(),
    fetchFollowCounts: jest.fn(),
    fetchMutualFollowers: jest.fn(),
    fetchUserSocialActivity: jest.fn(),
    setFollowState: jest.fn(),
  }),
}));

jest.mock('@/stores/recentlyViewedStore', () => ({
  useRecentlyViewedStore: (selector: (state: any) => unknown) =>
    selector({ trackView: jest.fn() }),
}));

jest.mock('@/lib/api/sample', () => ({
  __esModule: true,
  default: {
    getCreatorProfile: jest.fn(),
    getCreatorNFTs: jest.fn(),
    getCreatorCollections: jest.fn(),
    getCollectionById: jest.fn(),
    getCollectionNFTs: jest.fn(),
    trackEvent: jest.fn(),
    likeCollection: jest.fn(),
    unlikeCollection: jest.fn(),
    deleteCollection: jest.fn(),
  },
}));

jest.mock('@react-navigation/native', () => ({
  useRoute: () => ({ params: mockRouteParams }),
  useNavigation: () => ({ goBack: mockGoBack, navigate: mockNavigate }),
}));

jest.mock('expo-clipboard', () => ({
  setStringAsync: jest.fn(),
}));

jest.mock('@/hooks/useNFTDetail', () => ({
  useNFTDetail: () => ({
    nft: mockNftDetail,
    loading: false,
    error: null,
    refetch: jest.fn(),
  }),
}));

jest.mock('@/components/wallet/TransferHistory', () => ({
  __esModule: true,
  default: () => null,
}));

jest.mock('@/src/components/OptimizedImage', () => ({
  OptimizedImage: () => null,
}));

jest.mock('@/src/components/ImageGallery', () => ({
  ImageGallery: () => null,
}));

jest.mock('@/src/components/skeletons', () => ({
  NFTDetailSkeleton: () => null,
}));

jest.mock('@/components/ui/FavoriteButton', () => ({
  FavoriteButton: () => null,
}));

const flushPromises = async () => {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
};

function findByTestID(root: ReactTestInstance, testID: string): ReactTestInstance | undefined {
  return root.findAll((node) => node.props?.testID === testID)[0];
}

function findPressableByText(root: ReactTestInstance, label: string): ReactTestInstance {
  const match = root
    .findAll((node) => String(node.type) === 'RNPressable')
    .find((node) =>
      node.findAll((child) => String(child.type) === 'RNText' && child.children.join('').includes(label))
        .length > 0
    );
  if (!match) throw new Error(`Could not find pressable containing "${label}"`);
  return match;
}

function textContent(root: ReactTestInstance): string {
  return root
    .findAll((node) => String(node.type) === 'RNText')
    .map((node) => node.children.join(''))
    .join(' ');
}

describe('ReportModal entry points across detail screens', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockAuthState = { user: { id: 'viewer-1', walletAddress: 'GVIEWER' } };
    (isContentHidden as jest.Mock).mockResolvedValue(false);
    (submitReport as jest.Mock).mockResolvedValue(undefined);
    (apiClient.getCreatorProfile as jest.Mock).mockResolvedValue({
      id: 'creator-2',
      username: 'other_creator',
      displayName: 'Other Creator',
      avatarUrl: 'https://example.com/avatar.png',
      isVerified: false,
      isFollowing: false,
      followerCount: 10,
      followingCount: 5,
      nftCount: 2,
      collectionCount: 1,
      totalVolume: '100',
      walletAddress: 'GOTHER',
      createdAt: '2026-01-01T00:00:00Z',
    });
    (apiClient.getCreatorNFTs as jest.Mock).mockResolvedValue([]);
    (apiClient.getCreatorCollections as jest.Mock).mockResolvedValue([]);
    (apiClient.getCollectionById as jest.Mock).mockResolvedValue({
      id: 'col-2',
      name: 'Other Collection',
      description: 'Collection description',
      imageUrl: 'https://example.com/col.png',
      creatorId: 'creator-2',
      creator: { id: 'creator-2', address: 'GOTHER', username: 'other_creator' },
      nftCount: 3,
      isLiked: false,
      createdAt: '2026-01-01T00:00:00Z',
      updatedAt: '2026-01-01T00:00:00Z',
    });
    (apiClient.getCollectionNFTs as jest.Mock).mockResolvedValue([]);
    mockNftDetail = {
      id: 'nft-2',
      name: 'Other NFT',
      description: 'NFT description',
      imageUrl: 'https://example.com/nft.png',
      price: '10',
      currency: 'XLM',
      contractAddress: 'CCONTRACT',
      creatorId: 'creator-2',
      ownerId: 'owner-2',
      status: 'listed',
      createdAt: '2026-01-01T00:00:00Z',
      updatedAt: '2026-01-01T00:00:00Z',
      creator: { id: 'creator-2', address: 'GOTHER', username: 'other_creator' },
      owner: { id: 'owner-2', address: 'GOWNER', username: 'other_owner' },
      attributes: [],
      history: [],
    };
  });

  describe('CreatorProfileScreen', () => {
    it('renders report button on another creator profile, submits report, and hides immediately', async () => {
      let renderer!: ReturnType<typeof create>;
      act(() => {
        renderer = create(
          <CreatorProfileScreen
            route={{ params: { userId: 'creator-2' } }}
            navigation={{ goBack: mockGoBack, navigate: mockNavigate }}
          />
        );
      });
      await flushPromises();

      const reportButton = findByTestID(renderer.root, 'creator-profile-report-button');
      expect(reportButton).toBeDefined();
      expect(reportButton?.props.accessibilityRole).toBe('button');
      expect(reportButton?.props.accessibilityLabel).toBe('report.reportProfile');

      act(() => reportButton?.props.onPress());
      act(() => findPressableByText(renderer.root, 'Hide this content for me').props.onPress());
      await act(async () => {
        await findPressableByText(renderer.root, 'Send report').props.onPress();
      });

      expect(submitReport).toHaveBeenCalledWith({
        targetType: 'profile',
        targetId: 'creator-2',
        reason: 'spam',
        details: undefined,
        hideForMe: true,
      });
      expect(textContent(renderer.root)).toContain('report.hiddenProfileTitle');
    });

    it('hides report button on the user own profile', async () => {
      mockAuthState = { user: { id: 'creator-2', walletAddress: 'GOTHER' } };
      let renderer!: ReturnType<typeof create>;
      act(() => {
        renderer = create(
          <CreatorProfileScreen
            route={{ params: { userId: 'creator-2' } }}
            navigation={{ goBack: mockGoBack, navigate: mockNavigate }}
          />
        );
      });
      await flushPromises();

      expect(findByTestID(renderer.root, 'creator-profile-report-button')).toBeUndefined();
    });
  });

  describe('NFTDetailScreen', () => {
    it('renders report button on another user NFT, submits report, and hides immediately', async () => {
      mockRouteParams = { nftId: 'nft-2' };
      let renderer!: ReturnType<typeof create>;
      act(() => {
        renderer = create(<NFTDetailScreen />);
      });
      await flushPromises();

      const reportButton = findByTestID(renderer.root, 'nft-detail-report-button');
      expect(reportButton).toBeDefined();
      expect(reportButton?.props.accessibilityRole).toBe('button');
      expect(reportButton?.props.accessibilityLabel).toBe('report.reportNft');

      act(() => reportButton?.props.onPress());
      act(() => findPressableByText(renderer.root, 'Hide this content for me').props.onPress());
      await act(async () => {
        await findPressableByText(renderer.root, 'Send report').props.onPress();
      });

      expect(submitReport).toHaveBeenCalledWith({
        targetType: 'nft',
        targetId: 'nft-2',
        reason: 'spam',
        details: undefined,
        hideForMe: true,
      });
      expect(textContent(renderer.root)).toContain('report.hiddenNftTitle');
    });

    it('hides report button when the user owns or created the NFT', async () => {
      mockRouteParams = { nftId: 'nft-2' };
      mockAuthState = { user: { id: 'owner-2', walletAddress: 'GOWNER' } };
      let renderer!: ReturnType<typeof create>;
      act(() => {
        renderer = create(<NFTDetailScreen />);
      });
      await flushPromises();

      expect(findByTestID(renderer.root, 'nft-detail-report-button')).toBeUndefined();

      mockAuthState = { user: { id: 'creator-2', walletAddress: 'GOTHER' } };
      act(() => {
        renderer.update(<NFTDetailScreen />);
      });
      await flushPromises();

      expect(findByTestID(renderer.root, 'nft-detail-report-button')).toBeUndefined();
    });
  });

  describe('CollectionDetailScreen', () => {
    it('renders report button on another user collection, submits report, and hides immediately', async () => {
      let renderer!: ReturnType<typeof create>;
      act(() => {
        renderer = create(
          <CollectionDetailScreen
            route={{ params: { collectionId: 'col-2' } }}
            navigation={{ goBack: mockGoBack, navigate: mockNavigate }}
          />
        );
      });
      await flushPromises();

      const reportButton = findByTestID(renderer.root, 'collection-detail-report-button');
      expect(reportButton).toBeDefined();
      expect(reportButton?.props.accessibilityRole).toBe('button');
      expect(reportButton?.props.accessibilityLabel).toBe('report.reportCollection');

      act(() => reportButton?.props.onPress());
      act(() => findPressableByText(renderer.root, 'Hide this content for me').props.onPress());
      await act(async () => {
        await findPressableByText(renderer.root, 'Send report').props.onPress();
      });

      expect(submitReport).toHaveBeenCalledWith({
        targetType: 'collection',
        targetId: 'col-2',
        reason: 'spam',
        details: undefined,
        hideForMe: true,
      });
      expect(textContent(renderer.root)).toContain('report.hiddenCollectionTitle');
    });

    it('hides report button on the user own collection', async () => {
      mockAuthState = { user: { id: 'creator-2', walletAddress: 'GOTHER' } };
      let renderer!: ReturnType<typeof create>;
      act(() => {
        renderer = create(
          <CollectionDetailScreen
            route={{ params: { collectionId: 'col-2' } }}
            navigation={{ goBack: mockGoBack, navigate: mockNavigate }}
          />
        );
      });
      await flushPromises();

      expect(findByTestID(renderer.root, 'collection-detail-report-button')).toBeUndefined();
    });
  });
});
