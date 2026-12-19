// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest'
import { cleanup, render, screen, fireEvent, waitFor, within } from '@testing-library/react'
import { DataTable, type Column } from '../components/DataTable'
import { BanUserDialog } from '../components/BanUserDialog'
import { UserDetailModal, type UserDetailData } from '../components/UserDetailModal'
import UsersPage, { type UserSummary } from '../pages/UsersPage'
import { useAuth } from '../auth/useAuth'
import { mapWithConcurrency } from '../utils/concurrency'

vi.mock('../auth/useAuth', () => ({
  useAuth: vi.fn(),
}))

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  vi.clearAllMocks()
})

describe('DataTable Component', () => {
  interface TestRow {
    id: string
    name: string
    role: string
  }

  const columns: Column<TestRow>[] = [
    { key: 'name', header: 'User Name' },
    { key: 'role', header: 'Account Role' },
  ]

  const sampleData: TestRow[] = [
    { id: '1', name: 'Alice', role: 'Admin' },
    { id: '2', name: 'Bob', role: 'User' },
  ]

  it('renders table headers and rows correctly', () => {
    render(
      <DataTable<TestRow>
        columns={columns}
        data={sampleData}
        keyExtractor={(item) => item.id}
      />,
    )

    expect(screen.getByText('User Name')).toBeDefined()
    expect(screen.getByText('Account Role')).toBeDefined()
    expect(screen.getByText('Alice')).toBeDefined()
    expect(screen.getByText('Bob')).toBeDefined()
  })

  it('displays loading indicator when loading is true', () => {
    render(
      <DataTable<TestRow>
        columns={columns}
        data={[]}
        loading={true}
        keyExtractor={(item) => item.id}
      />,
    )

    expect(screen.getByText('Loading data…')).toBeDefined()
  })

  it('displays empty message when data is empty', () => {
    render(
      <DataTable<TestRow>
        columns={columns}
        data={[]}
        emptyMessage="No users found."
        keyExtractor={(item) => item.id}
      />,
    )

    expect(screen.getByText('No users found.')).toBeDefined()
  })

  it('triggers onRowClick when a row is clicked', () => {
    const onRowClick = vi.fn()
    render(
      <DataTable<TestRow>
        columns={columns}
        data={sampleData}
        keyExtractor={(item) => item.id}
        onRowClick={onRowClick}
      />,
    )

    fireEvent.click(screen.getByText('Alice'))
    expect(onRowClick).toHaveBeenCalledWith(sampleData[0])
  })

  it('renders pagination controls and triggers page change', () => {
    const onPageChange = vi.fn()
    render(
      <DataTable<TestRow>
        columns={columns}
        data={sampleData}
        keyExtractor={(item) => item.id}
        pagination={{
          page: 1,
          pageSize: 2,
          total: 10,
          onPageChange,
        }}
      />,
    )

    expect(screen.getByText('1 / 5')).toBeDefined()
    const nextBtn = screen.getByLabelText('Next page')
    fireEvent.click(nextBtn)
    expect(onPageChange).toHaveBeenCalledWith(2)
  })
})

describe('BanUserDialog Component', () => {
  const sampleUser = {
    id: 'user-123',
    username: 'cryptocreator',
    email: 'creator@example.com',
  }

  it('renders user display name and inputs', () => {
    render(
      <BanUserDialog
        open={true}
        user={sampleUser}
        onClose={vi.fn()}
        onSubmit={vi.fn()}
      />,
    )

    expect(screen.getByText('Ban User Account')).toBeDefined()
    expect(screen.getByText('cryptocreator')).toBeDefined()
  })

  it('requires a reason before proceeding to confirmation', async () => {
    render(
      <BanUserDialog
        open={true}
        user={sampleUser}
        onClose={vi.fn()}
        onSubmit={vi.fn()}
      />,
    )

    const continueBtn = screen.getByText('Continue to Confirmation')
    fireEvent.click(continueBtn)

    expect(screen.getByText('A reason is required to ban a user.')).toBeDefined()
  })

  it('transitions to confirmation step when a valid reason is entered', () => {
    render(
      <BanUserDialog
        open={true}
        user={sampleUser}
        onClose={vi.fn()}
        onSubmit={vi.fn()}
      />,
    )

    const textarea = screen.getByPlaceholderText(/Malicious auction activity/i)
    fireEvent.change(textarea, { target: { value: 'Spamming fake collections' } })

    const continueBtn = screen.getByText('Continue to Confirmation')
    fireEvent.click(continueBtn)

    expect(screen.getByText(/Warning: Immediate Account Suspension/i)).toBeDefined()
    expect(screen.getByText('Confirm Ban')).toBeDefined()
  })

  it('calls onSubmit with the trimmed reason upon confirmation', async () => {
    const onSubmit = vi.fn()
    render(
      <BanUserDialog
        open={true}
        user={sampleUser}
        onClose={vi.fn()}
        onSubmit={onSubmit}
      />,
    )

    const textarea = screen.getByPlaceholderText(/Malicious auction activity/i)
    fireEvent.change(textarea, { target: { value: '  Repeated TOS violations  ' } })

    fireEvent.click(screen.getByText('Continue to Confirmation'))
    fireEvent.click(screen.getByText('Confirm Ban'))

    expect(onSubmit).toHaveBeenCalledWith('Repeated TOS violations')
  })
})

describe('UserDetailModal Component', () => {
  const sampleDetail: UserDetailData = {
    user: {
      id: 'usr-999',
      username: 'artmaster',
      email: 'art@nftopia.io',
      role: 'CREATOR',
      isBanned: false,
      isEmailVerified: true,
      twoFactorEnabled: true,
      walletAddress: 'GBTYZX24756QJ2KGLRQLA725PQ2FUV3I54P67B46Z3W3R3Q5B6N7T8S9',
      walletProvider: 'Freighter',
      createdAt: '2026-03-01T12:00:00.000Z',
    },
    wallets: [
      {
        walletAddress: 'GBTYZX24756QJ2KGLRQLA725PQ2FUV3I54P67B46Z3W3R3Q5B6N7T8S9',
        walletProvider: 'Freighter',
        isPrimary: true,
        balance: '1234.5678900',
      },
    ],
    activitySummary: {
      collectionsCount: 4,
      nftsOwned: 18,
      nftsCreated: 42,
    },
    auditTrail: [
      {
        id: 'audit-1',
        action: 'BAN_USER',
        adminId: 'admin-alpha',
        createdAt: '2026-04-10T14:30:00.000Z',
        afterState: { isBanned: true, reason: 'Suspicious bid automation' },
      },
      {
        id: 'audit-2',
        action: 'UNBAN_USER',
        adminId: 'admin-beta',
        createdAt: '2026-04-11T09:00:00.000Z',
        afterState: { isBanned: false },
      },
    ],
  }

  it('renders profile information correctly', () => {
    render(
      <UserDetailModal
        open={true}
        userId="usr-999"
        detail={sampleDetail}
        onClose={vi.fn()}
        onBanClick={vi.fn()}
        onUnbanClick={vi.fn()}
      />,
    )

    // Username renders both in the always-visible header and in the
    // (default-active) Profile tab body, so more than one match is expected.
    expect(screen.getAllByText('artmaster').length).toBeGreaterThan(0)
    expect(screen.getByText('art@nftopia.io')).toBeDefined()
    expect(screen.getByText('Email Verified')).toBeDefined()
    expect(screen.getByText('2FA Enabled')).toBeDefined()
    expect(screen.getByText('Active')).toBeDefined()
  })

  it('renders Stellar wallet information and explorer link', () => {
    render(
      <UserDetailModal
        open={true}
        userId="usr-999"
        detail={sampleDetail}
        onClose={vi.fn()}
        onBanClick={vi.fn()}
        onUnbanClick={vi.fn()}
      />,
    )

    fireEvent.click(screen.getByText(/Stellar Wallet/i))
    // The address renders in both the "Primary Stellar Wallet" card and the
    // linked-wallets list below it (this fixture's one wallet is the primary),
    // so more than one match is expected.
    expect(screen.getAllByText(sampleDetail.user.walletAddress!).length).toBeGreaterThan(0)
    expect(screen.getByText('View on Stellar.expert')).toBeDefined()
    // The balance (#695) shows once in the primary-wallet card and once in
    // the linked-wallets row below it, same dual-render as the address.
    expect(screen.getAllByText('1234.5679 XLM').length).toBeGreaterThan(0)
  })

  it('shows "Balance unavailable" when a wallet has no resolvable balance', () => {
    const detailWithoutBalance: UserDetailData = {
      ...sampleDetail,
      wallets: [{ ...sampleDetail.wallets[0], balance: null }],
    }
    render(
      <UserDetailModal
        open={true}
        userId="usr-999"
        detail={detailWithoutBalance}
        onClose={vi.fn()}
        onBanClick={vi.fn()}
        onUnbanClick={vi.fn()}
      />,
    )

    fireEvent.click(screen.getByText(/Stellar Wallet/i))
    expect(screen.getAllByText('Balance unavailable').length).toBeGreaterThan(0)
  })

  it('renders activity summary counters', () => {
    render(
      <UserDetailModal
        open={true}
        userId="usr-999"
        detail={sampleDetail}
        onClose={vi.fn()}
        onBanClick={vi.fn()}
        onUnbanClick={vi.fn()}
      />,
    )

    fireEvent.click(screen.getByText(/Activity Summary/i))
    expect(screen.getByText('4')).toBeDefined() // collections
    expect(screen.getByText('18')).toBeDefined() // nfts owned
    expect(screen.getByText('42')).toBeDefined() // nfts created
  })

  it('renders moderation history with ban and unban audit events', () => {
    render(
      <UserDetailModal
        open={true}
        userId="usr-999"
        detail={sampleDetail}
        onClose={vi.fn()}
        onBanClick={vi.fn()}
        onUnbanClick={vi.fn()}
      />,
    )

    fireEvent.click(screen.getByText(/Moderation History/i))
    expect(screen.getByText('BAN_USER')).toBeDefined()
    expect(screen.getByText('UNBAN_USER')).toBeDefined()
    expect(screen.getByText('Suspicious bid automation')).toBeDefined()
  })

  it('triggers onBanClick when ban button is clicked', () => {
    const onBanClick = vi.fn()
    render(
      <UserDetailModal
        open={true}
        userId="usr-999"
        detail={sampleDetail}
        onClose={vi.fn()}
        onBanClick={onBanClick}
        onUnbanClick={vi.fn()}
      />,
    )

    fireEvent.click(screen.getByText('Ban Account'))
    expect(onBanClick).toHaveBeenCalledWith(sampleDetail.user)
  })
})

describe('mapWithConcurrency utility', () => {
  it('caps in-flight workers at the concurrency limit and preserves order', async () => {
    let active = 0
    let maxActive = 0
    const items = [1, 2, 3, 4, 5, 6]

    const results = await mapWithConcurrency(items, 2, async (item) => {
      active += 1
      maxActive = Math.max(maxActive, active)
      await new Promise((resolve) => setTimeout(resolve, 10))
      active -= 1
      if (item === 4) {
        throw new Error('boom-4')
      }
      return item * 10
    })

    expect(maxActive).toBeLessThanOrEqual(2)
    expect(maxActive).toBe(2)
    expect(results[0]).toEqual({ status: 'fulfilled', value: 10 })
    expect(results[3]).toMatchObject({ status: 'rejected' })
    expect(results[5]).toEqual({ status: 'fulfilled', value: 60 })
  })
})

describe('BanUserDialog Bulk Mode', () => {
  const bulkTargets = [
    { id: 'u-1', username: 'spammer1', email: 'spam1@example.com' },
    { id: 'u-2', username: 'spammer2', email: 'spam2@example.com' },
  ]

  it('lists all selected users and requires a shared reason before confirmation', () => {
    render(
      <BanUserDialog
        open={true}
        users={bulkTargets}
        onClose={vi.fn()}
        onSubmit={vi.fn()}
      />,
    )

    expect(screen.getByText('Ban 2 User Accounts')).toBeDefined()
    const list = screen.getByRole('list', { name: 'Users to ban' })
    expect(within(list).getByText('spammer1')).toBeDefined()
    expect(within(list).getByText('spammer2')).toBeDefined()

    fireEvent.click(screen.getByText('Continue to Confirmation'))
    expect(screen.getByText('A reason is required to ban the selected users.')).toBeDefined()
  })

  it('shows bulk confirmation warning and submits trimmed reason', () => {
    const onSubmit = vi.fn()
    render(
      <BanUserDialog
        open={true}
        users={bulkTargets}
        onClose={vi.fn()}
        onSubmit={onSubmit}
      />,
    )

    fireEvent.change(screen.getByPlaceholderText(/Malicious auction activity/i), {
      target: { value: '  Coordinated bot ring  ' },
    })
    fireEvent.click(screen.getByText('Continue to Confirmation'))

    expect(screen.getByText(/2 selected users/i)).toBeDefined()
    fireEvent.click(screen.getByRole('button', { name: 'Confirm Ban (2)' }))

    expect(onSubmit).toHaveBeenCalledWith('Coordinated bot ring')
  })
})

describe('UsersPage Bulk Selection and Ban', () => {
  const CURRENT_ADMIN_ID = 'admin-self'

  function makeUsers(): UserSummary[] {
    return [
      {
        id: CURRENT_ADMIN_ID,
        username: 'adminuser',
        email: 'admin@nftopia.io',
        role: 'ADMIN',
        isBanned: false,
        createdAt: '2026-01-01T00:00:00.000Z',
      },
      {
        id: 'user-active-1',
        username: 'bot_one',
        email: 'bot1@spam.test',
        role: 'USER',
        isBanned: false,
        createdAt: '2026-02-01T00:00:00.000Z',
      },
      {
        id: 'user-active-2',
        username: 'bot_two',
        email: 'bot2@spam.test',
        role: 'USER',
        isBanned: false,
        createdAt: '2026-02-02T00:00:00.000Z',
      },
      {
        id: 'user-active-3',
        username: 'bot_three',
        email: 'bot3@spam.test',
        role: 'USER',
        isBanned: false,
        createdAt: '2026-02-03T00:00:00.000Z',
      },
      {
        id: 'user-already-banned',
        username: 'old_banned',
        email: 'banned@spam.test',
        role: 'USER',
        isBanned: true,
        createdAt: '2026-01-15T00:00:00.000Z',
      },
    ]
  }

  function setupUsersPage(options?: {
    users?: UserSummary[]
    banHandler?: (userId: string, body: unknown) => Promise<Response> | Response
  }) {
    let currentUsers = (options?.users ?? makeUsers()).map((u) => ({ ...u }))

    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      const banMatch = url.match(/\/admin\/users\/([^/]+)\/ban$/)
      if (init?.method === 'PUT' && banMatch) {
        const userId = banMatch[1]
        const parsedBody = init.body ? JSON.parse(String(init.body)) : null
        if (options?.banHandler) {
          const customRes = await options.banHandler(userId, parsedBody)
          if (customRes.ok) {
            currentUsers = currentUsers.map((u) =>
              u.id === userId ? { ...u, isBanned: true } : u,
            )
          }
          return customRes
        }
        currentUsers = currentUsers.map((u) =>
          u.id === userId ? { ...u, isBanned: true } : u,
        )
        return Response.json({ id: userId, isBanned: true })
      }

      if (url.includes('/admin/users?')) {
        return Response.json({ users: currentUsers, total: currentUsers.length })
      }

      return Response.json({}, { status: 404 })
    })

    const authState = {
      status: 'authenticated' as const,
      token: 'admin-token',
      user: {
        id: CURRENT_ADMIN_ID,
        email: 'admin@nftopia.io',
        username: 'adminuser',
        role: 'ADMIN',
      },
    }

    const store = {
      getState: () => authState,
      subscribe: () => () => {},
      restore: vi.fn(),
      login: vi.fn(),
      verifyTwoFactor: vi.fn(),
      logout: vi.fn(),
      handleUnauthorized: vi.fn(),
    }

    vi.mocked(useAuth).mockReturnValue({ state: authState, store } as never)
    vi.stubGlobal('fetch', fetchMock)
    return { fetchMock }
  }

  it('excludes current admin and already-banned users from selection and self-ban', async () => {
    const { fetchMock } = setupUsersPage()
    render(<UsersPage />)

    await screen.findByText('bot_one')

    const selfCheckbox = screen.getByLabelText('Select adminuser') as HTMLInputElement
    const bannedCheckbox = screen.getByLabelText('Select old_banned') as HTMLInputElement
    const activeCheckbox1 = screen.getByLabelText('Select bot_one') as HTMLInputElement
    const activeCheckbox2 = screen.getByLabelText('Select bot_two') as HTMLInputElement

    expect(selfCheckbox.disabled).toBe(true)
    expect(bannedCheckbox.disabled).toBe(true)
    expect(activeCheckbox1.disabled).toBe(false)
    expect(activeCheckbox2.disabled).toBe(false)

    // Individual Ban button on current admin's own row is also disabled
    const adminRow = screen.getByText('adminuser').closest('tr')!
    const adminBanBtn = within(adminRow).getByRole('button', { name: 'Ban' }) as HTMLButtonElement
    expect(adminBanBtn.disabled).toBe(true)

    // Select-all-on-page selects only eligible active non-self users (3 total)
    const selectAllCheckbox = screen.getByLabelText('Select all users on page') as HTMLInputElement
    fireEvent.click(selectAllCheckbox)

    expect(screen.getByText('3 selected')).toBeDefined()
    expect(selfCheckbox.checked).toBe(false)
    expect(bannedCheckbox.checked).toBe(false)
    expect(activeCheckbox1.checked).toBe(true)
    expect(activeCheckbox2.checked).toBe(true)
    expect(selectAllCheckbox.checked).toBe(true)

    // Selecting a row checkbox does not open the user detail modal
    expect(
      fetchMock.mock.calls.some(([url]) => /\/admin\/users\/user-active-1$/.test(String(url))),
    ).toBe(false)

    // Toggle select-all-on-page again to deselect all
    fireEvent.click(selectAllCheckbox)
    expect(screen.queryByText(/\d+ selected/)).toBeNull()
    expect((screen.getByRole('button', { name: 'Ban selected' }) as HTMLButtonElement).disabled).toBe(
      true,
    )
  })

  it('bans multiple selected users with one confirmed reason, bounded concurrency, and refreshes the list', async () => {
    let activeBans = 0
    let maxActiveBans = 0

    const extraUsers: UserSummary[] = [
      ...makeUsers(),
      {
        id: 'user-active-4',
        username: 'bot_four',
        email: 'bot4@spam.test',
        role: 'USER',
        isBanned: false,
        createdAt: '2026-02-04T00:00:00.000Z',
      },
      {
        id: 'user-active-5',
        username: 'bot_five',
        email: 'bot5@spam.test',
        role: 'USER',
        isBanned: false,
        createdAt: '2026-02-05T00:00:00.000Z',
      },
      {
        id: 'user-active-6',
        username: 'bot_six',
        email: 'bot6@spam.test',
        role: 'USER',
        isBanned: false,
        createdAt: '2026-02-06T00:00:00.000Z',
      },
    ]

    const { fetchMock } = setupUsersPage({
      users: extraUsers,
      banHandler: async (userId) => {
        activeBans += 1
        maxActiveBans = Math.max(maxActiveBans, activeBans)
        await new Promise((resolve) => setTimeout(resolve, 15))
        activeBans -= 1
        return Response.json({ id: userId, isBanned: true })
      },
    })

    render(<UsersPage />)
    await screen.findByText('bot_six')

    fireEvent.click(screen.getByLabelText('Select all users on page'))
    expect(screen.getByText('6 selected')).toBeDefined()

    fireEvent.click(screen.getByRole('button', { name: 'Ban selected' }))
    expect(screen.getByText('Ban 6 User Accounts')).toBeDefined()

    fireEvent.change(screen.getByPlaceholderText(/Malicious auction activity/i), {
      target: { value: 'Automated spam ring' },
    })
    fireEvent.click(screen.getByText('Continue to Confirmation'))
    fireEvent.click(screen.getByRole('button', { name: 'Confirm Ban (6)' }))

    const resultsRegion = await screen.findByRole('status', { name: 'Bulk ban results' })
    expect(within(resultsRegion).getByText('Banned 6 users successfully.')).toBeDefined()
    expect(within(resultsRegion).getByText('bot_one')).toBeDefined()
    expect(within(resultsRegion).getByText('bot_six')).toBeDefined()

    // Bounded concurrency check (limit = 4 for 6 targets)
    expect(maxActiveBans).toBeGreaterThan(1)
    expect(maxActiveBans).toBeLessThanOrEqual(4)

    // Verify every eligible user was banned with the shared reason, and neither self nor already-banned was called
    const banCalls = fetchMock.mock.calls.filter(
      ([url, init]) => init?.method === 'PUT' && /\/admin\/users\/.+\/ban$/.test(String(url)),
    )
    expect(banCalls).toHaveLength(6)
    for (const [url, init] of banCalls) {
      expect(String(url)).not.toContain(CURRENT_ADMIN_ID)
      expect(String(url)).not.toContain('user-already-banned')
      expect(init?.body).toBe(JSON.stringify({ reason: 'Automated spam ring' }))
    }

    // List refreshed afterwards: initial load + post-ban refresh
    const listCalls = fetchMock.mock.calls.filter(([url]) => String(url).includes('/admin/users?'))
    expect(listCalls.length).toBeGreaterThanOrEqual(2)

    // Selection cleared after full success
    expect(screen.queryByText(/\d+ selected/)).toBeNull()
  })

  it('reports per-user successes and failures on partial failure and keeps failed users selected', async () => {
    const { fetchMock } = setupUsersPage({
      banHandler: async (userId) => {
        if (userId === 'user-active-2') {
          return new Response(
            JSON.stringify({ statusCode: 500, message: 'Database write timeout' }),
            { status: 500, headers: { 'Content-Type': 'application/json' } },
          )
        }
        return Response.json({ id: userId, isBanned: true })
      },
    })

    render(<UsersPage />)
    await screen.findByText('bot_one')

    fireEvent.click(screen.getByLabelText('Select bot_one'))
    fireEvent.click(screen.getByLabelText('Select bot_two'))
    fireEvent.click(screen.getByLabelText('Select bot_three'))
    expect(screen.getByText('3 selected')).toBeDefined()

    fireEvent.click(screen.getByRole('button', { name: 'Ban selected' }))
    fireEvent.change(screen.getByPlaceholderText(/Malicious auction activity/i), {
      target: { value: 'Bot ring cleanup' },
    })
    fireEvent.click(screen.getByText('Continue to Confirmation'))
    fireEvent.click(screen.getByRole('button', { name: 'Confirm Ban (3)' }))

    const resultsRegion = await screen.findByRole('alert', { name: 'Bulk ban results' })
    expect(
      within(resultsRegion).getByText('Bulk ban partially completed: 2 succeeded, 1 failed.'),
    ).toBeDefined()

    // Succeeded users are not hidden by partial failure
    const botOneItem = within(resultsRegion).getByText('bot_one').closest('li')!
    expect(within(botOneItem).getByText('Banned')).toBeDefined()

    const botThreeItem = within(resultsRegion).getByText('bot_three').closest('li')!
    expect(within(botThreeItem).getByText('Banned')).toBeDefined()

    // Failed user shows failure badge and server error message
    const botTwoItem = within(resultsRegion).getByText('bot_two').closest('li')!
    expect(within(botTwoItem).getByText('Failed')).toBeDefined()
    expect(within(botTwoItem).getByText(/Database write timeout/)).toBeDefined()

    // Refreshed list shows bot_one & bot_three banned (disabled) and keeps only bot_two selected
    await waitFor(() => {
      expect((screen.getByLabelText('Select bot_one') as HTMLInputElement).disabled).toBe(true)
      expect((screen.getByLabelText('Select bot_three') as HTMLInputElement).disabled).toBe(true)
      expect((screen.getByLabelText('Select bot_two') as HTMLInputElement).checked).toBe(true)
    })
    expect(screen.getByText('1 selected')).toBeDefined()

    // Refresh occurred after batch
    const listCalls = fetchMock.mock.calls.filter(([url]) => String(url).includes('/admin/users?'))
    expect(listCalls.length).toBeGreaterThanOrEqual(2)
  })
})
