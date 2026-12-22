package com.example

import android.Manifest
import android.os.Build
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.BackHandler
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.animation.Crossfade
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.navigationBars
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawing
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.Dashboard
import androidx.compose.material.icons.outlined.History
import androidx.compose.material.icons.outlined.Inbox
import androidx.compose.material.icons.outlined.Security
import androidx.compose.material.icons.rounded.Dashboard
import androidx.compose.material.icons.rounded.History
import androidx.compose.material.icons.rounded.Inbox
import androidx.compose.material.icons.rounded.Security
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.NavigationBar
import androidx.compose.material3.NavigationBarItem
import androidx.compose.material3.NavigationBarItemDefaults
import androidx.compose.material3.NavigationRail
import androidx.compose.material3.NavigationRailItem
import androidx.compose.material3.NavigationRailItemDefaults
import androidx.compose.material3.Scaffold
import androidx.compose.material3.SnackbarHost
import androidx.compose.material3.SnackbarHostState
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.unit.dp
import androidx.credentials.CredentialManager
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.viewmodel.compose.viewModel
import androidx.lifecycle.viewmodel.initializer
import androidx.lifecycle.viewmodel.viewModelFactory
import com.example.auth.signOutSecurely
import com.example.data.firestore.PrivateNumberRepository
import com.example.notifications.ReplacementNotificationHelper
import com.example.ui.screens.AuthScreen
import com.example.ui.screens.DashboardScreen
import com.example.ui.screens.HistoryScreen
import com.example.ui.screens.InboxScreen
import com.example.ui.screens.PrivacyScreen
import com.example.ui.screens.ProviderAdapterBottomSheet
import com.example.ui.screens.RequestNumberBottomSheet
import com.example.ui.theme.ElectricPurple
import com.example.ui.theme.ObsidianCard
import com.example.ui.theme.ObsidianSurface
import com.example.ui.theme.ObsidianVoid
import com.example.ui.theme.PrivateNumber62Theme
import com.example.ui.theme.PurpleGlowContainer
import com.example.ui.theme.SoftLavender
import com.example.ui.theme.TextSecondary
import com.example.ui.viewmodel.MainViewModel
import com.google.firebase.Firebase
import com.google.firebase.auth.FirebaseAuth
import com.google.firebase.auth.auth

private enum class AppTab(
    val label: String,
    val selectedIcon: ImageVector,
    val unselectedIcon: ImageVector,
    val testTag: String
) {
    DASHBOARD("Beranda", Icons.Rounded.Dashboard, Icons.Outlined.Dashboard, "nav_dashboard"),
    INBOX("Inbox", Icons.Rounded.Inbox, Icons.Outlined.Inbox, "nav_inbox"),
    HISTORY("Riwayat", Icons.Rounded.History, Icons.Outlined.History, "nav_history"),
    PRIVACY("Privasi", Icons.Rounded.Security, Icons.Outlined.Security, "nav_privacy")
}

class MainActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge()
        setContent {
            PrivateNumber62Theme {
                AppContent()
            }
        }
    }
}

@Composable
private fun AppContent() {
    var currentUser by remember { mutableStateOf(Firebase.auth.currentUser) }

    DisposableEffect(Unit) {
        val listener = FirebaseAuth.AuthStateListener { auth ->
            currentUser = auth.currentUser
        }
        Firebase.auth.addAuthStateListener(listener)
        onDispose { Firebase.auth.removeAuthStateListener(listener) }
    }

    val user = currentUser
    if (user == null) {
        AuthScreen(onAuthSuccess = { currentUser = Firebase.auth.currentUser })
    } else {
        key(user.uid) {
            AuthenticatedShell(
                currentUserId = user.uid,
                displayName = user.displayName.orEmpty(),
                email = user.email.orEmpty(),
                photoUrl = user.photoUrl?.toString()
            )
        }
    }
}

@Composable
private fun AuthenticatedShell(
    currentUserId: String,
    displayName: String,
    email: String,
    photoUrl: String?
) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val credentialManager = remember(context) { CredentialManager.create(context) }

    val mainViewModel: MainViewModel = viewModel(
        key = currentUserId,
        factory = viewModelFactory {
            initializer {
                MainViewModel(
                    repository = PrivateNumberRepository(
                        auth = Firebase.auth,
                        workerBaseUrl = BuildConfig.WORKER_BASE_URL
                    ),
                    currentUserId = currentUserId,
                    userDisplayName = displayName,
                    userEmail = email,
                    userPhotoUrl = photoUrl
                )
            }
        }
    )

    val profileState by mainViewModel.userProfile.collectAsStateWithLifecycle()
    val numbersState by mainViewModel.virtualNumbers.collectAsStateWithLifecycle()
    val requestsState by mainViewModel.numberRequests.collectAsStateWithLifecycle()
    val messagesState by mainViewModel.messages.collectAsStateWithLifecycle()
    val logsState by mainViewModel.privacyLogs.collectAsStateWithLifecycle()
    val replacementJobsState by mainViewModel.replacementJobs.collectAsStateWithLifecycle()
    val notificationsState by mainViewModel.notifications.collectAsStateWithLifecycle()
    val selectedFilter by mainViewModel.selectedInboxFilter.collectAsStateWithLifecycle()
    val searchQuery by mainViewModel.inboxSearchQuery.collectAsStateWithLifecycle()
    val isBusy by mainViewModel.isActionBusy.collectAsStateWithLifecycle()
    val requestSubmissionState by mainViewModel.requestSubmissionState.collectAsStateWithLifecycle()
    val feedback by mainViewModel.feedbackMessage.collectAsStateWithLifecycle()

    var currentTab by rememberSaveable { mutableStateOf(AppTab.DASHBOARD) }
    var showRequestSheet by remember { mutableStateOf(false) }
    var showAdapterSheet by remember { mutableStateOf(false) }
    var hasRequestedNotifPermission by rememberSaveable { mutableStateOf(false) }

    val notificationPermissionLauncher = rememberLauncherForActivityResult(
        contract = ActivityResultContracts.RequestPermission()
    ) { granted ->
        if (granted) {
            val unread = (notificationsState as? com.example.ui.viewmodel.UiState.Success)?.data.orEmpty()
            ReplacementNotificationHelper.notifyUnreadReplacements(context, currentUserId, unread)
        }
    }

    val snackbarHostState = remember { SnackbarHostState() }

    LaunchedEffect(notificationsState) {
        val list = (notificationsState as? com.example.ui.viewmodel.UiState.Success)?.data.orEmpty()
        val hasUnreadAlert = list.any { !it.read && (it.kind == "NUMBER_REPLACED" || it.kind == "REPLACEMENT_FAILED") }
        if (hasUnreadAlert) {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU &&
                !ReplacementNotificationHelper.hasNotificationPermission(context) &&
                !hasRequestedNotifPermission
            ) {
                hasRequestedNotifPermission = true
                notificationPermissionLauncher.launch(Manifest.permission.POST_NOTIFICATIONS)
            } else {
                ReplacementNotificationHelper.notifyUnreadReplacements(context, currentUserId, list)
            }
        }
    }

    LaunchedEffect(feedback) {
        val msg = feedback
        if (!msg.isNullOrBlank()) {
            snackbarHostState.showSnackbar(msg)
            mainViewModel.clearFeedback()
        }
    }

    // Back gesture returns secondary tabs to Dashboard
    BackHandler(enabled = currentTab != AppTab.DASHBOARD) {
        currentTab = AppTab.DASHBOARD
    }

    if (showRequestSheet) {
        RequestNumberBottomSheet(
            isBusy = isBusy,
            onDismiss = { showRequestSheet = false },
            onSubmit = { type, purpose, adapterKey ->
                mainViewModel.submitNumberRequest(type, purpose, adapterKey)
                showRequestSheet = false
            }
        )
    }

    if (showAdapterSheet) {
        ProviderAdapterBottomSheet(onDismiss = { showAdapterSheet = false })
    }

    BoxWithConstraints(
        modifier = Modifier
            .fillMaxSize()
            .background(ObsidianVoid)
    ) {
        val useRail = maxWidth >= 600.dp

        Scaffold(
            modifier = Modifier.fillMaxSize(),
            containerColor = ObsidianVoid,
            contentWindowInsets = WindowInsets.safeDrawing,
            snackbarHost = { SnackbarHost(hostState = snackbarHostState) },
            bottomBar = {
                if (!useRail) {
                    NavigationBar(
                        containerColor = ObsidianCard,
                        tonalElevation = 4.dp,
                        windowInsets = WindowInsets.navigationBars
                    ) {
                        AppTab.entries.forEach { tab ->
                            val selected = currentTab == tab
                            NavigationBarItem(
                                selected = selected,
                                onClick = { currentTab = tab },
                                icon = {
                                    Icon(
                                        imageVector = if (selected) tab.selectedIcon else tab.unselectedIcon,
                                        contentDescription = tab.label
                                    )
                                },
                                label = { Text(tab.label, style = MaterialTheme.typography.labelSmall) },
                                colors = NavigationBarItemDefaults.colors(
                                    selectedIconColor = SoftLavender,
                                    selectedTextColor = SoftLavender,
                                    indicatorColor = PurpleGlowContainer,
                                    unselectedIconColor = TextSecondary,
                                    unselectedTextColor = TextSecondary
                                ),
                                modifier = Modifier.testTag(tab.testTag)
                            )
                        }
                    }
                }
            }
        ) { innerPadding ->
            Row(
                modifier = Modifier
                    .fillMaxSize()
                    .padding(innerPadding)
            ) {
                if (useRail) {
                    NavigationRail(
                        containerColor = ObsidianSurface,
                        modifier = Modifier.windowInsetsPadding(WindowInsets.navigationBars)
                    ) {
                        AppTab.entries.forEach { tab ->
                            val selected = currentTab == tab
                            NavigationRailItem(
                                selected = selected,
                                onClick = { currentTab = tab },
                                icon = {
                                    Icon(
                                        imageVector = if (selected) tab.selectedIcon else tab.unselectedIcon,
                                        contentDescription = tab.label
                                    )
                                },
                                label = { Text(tab.label) },
                                colors = NavigationRailItemDefaults.colors(
                                    selectedIconColor = SoftLavender,
                                    selectedTextColor = ElectricPurple,
                                    indicatorColor = PurpleGlowContainer,
                                    unselectedIconColor = TextSecondary,
                                    unselectedTextColor = TextSecondary
                                ),
                                modifier = Modifier.testTag(tab.testTag)
                            )
                        }
                    }
                }

                Box(modifier = Modifier.weight(1f).fillMaxSize()) {
                    Crossfade(targetState = currentTab, label = "tab_crossfade") { tab ->
                        when (tab) {
                            AppTab.DASHBOARD -> DashboardScreen(
                                displayName = displayName,
                                profileState = profileState,
                                numbersState = numbersState,
                                requestsState = requestsState,
                                messagesState = messagesState,
                                notificationsState = notificationsState,
                                requestSubmissionState = requestSubmissionState,
                                isBusy = isBusy,
                                onRequestNumberClick = { showRequestSheet = true },
                                onOpenAdapterSheet = {
                                    mainViewModel.recordAdapterInspection()
                                    showAdapterSheet = true
                                },
                                onCancelRequest = { mainViewModel.cancelNumberRequest(it) },
                                onToggleAutoReplace = mainViewModel::toggleAutoReplace,
                                onTriggerReplacement = mainViewModel::requestNumberReplacement,
                                onMarkNotificationRead = mainViewModel::markNotificationRead,
                                onDismissSubmissionBanner = mainViewModel::clearRequestSubmissionState,
                                onOpenInboxClick = { currentTab = AppTab.INBOX }
                            )

                            AppTab.INBOX -> InboxScreen(
                                currentUserId = currentUserId,
                                profileState = profileState,
                                numbersState = numbersState,
                                messagesState = messagesState,
                                selectedFilter = selectedFilter,
                                searchQuery = searchQuery,
                                onSelectFilter = mainViewModel::selectInboxFilter,
                                onSearchChange = mainViewModel::updateInboxSearch,
                                onToggleRead = mainViewModel::toggleMessageRead,
                                onTogglePinned = mainViewModel::toggleMessagePinned,
                                onToggleArchived = mainViewModel::toggleMessageArchived,
                                onDeleteMessage = mainViewModel::deleteMessage,
                                onCopiedOtp = { mainViewModel.postFeedback("Kode OTP disalin secara privat.") }
                            )

                            AppTab.HISTORY -> HistoryScreen(
                                currentUserId = currentUserId,
                                profileState = profileState,
                                numbersState = numbersState,
                                messagesState = messagesState,
                                requestsState = requestsState,
                                replacementJobsState = replacementJobsState,
                                logsState = logsState,
                                onToggleRead = mainViewModel::toggleMessageRead,
                                onTogglePinned = mainViewModel::toggleMessagePinned,
                                onToggleArchived = mainViewModel::toggleMessageArchived,
                                onDeleteMessage = mainViewModel::deleteMessage,
                                onCancelRequest = mainViewModel::cancelNumberRequest,
                                onClearArchivedSms = mainViewModel::clearArchivedMessages,
                                onClearPrivacyLogs = mainViewModel::clearPrivacyLogs,
                                onCopiedOtp = { mainViewModel.postFeedback("Kode OTP disalin secara privat.") }
                            )

                            AppTab.PRIVACY -> PrivacyScreen(
                                uid = currentUserId,
                                displayName = displayName,
                                email = email,
                                profileState = profileState,
                                isBusy = isBusy,
                                onUpdatePrivacy = mainViewModel::updatePrivacySettings,
                                onOpenAdapterSheet = {
                                    mainViewModel.recordAdapterInspection()
                                    showAdapterSheet = true
                                },
                                onSignOutClick = {
                                    signOutSecurely(
                                        credentialManager = credentialManager,
                                        scope = scope
                                    )
                                }
                            )
                        }
                    }
                }
            }
        }
    }
}
