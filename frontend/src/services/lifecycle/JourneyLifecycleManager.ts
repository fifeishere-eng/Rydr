import { JourneyObject } from '../../types/routing';
import { JourneyLifecycleState, JourneySessionState } from '../../types/lifecycle';
import { SessionPersistenceEngine } from './SessionPersistenceEngine';
import { NavigationController, NavigationState } from '../navigation/NavigationController';
import { BackgroundHealthMonitor } from '../background/BackgroundHealthMonitor';

/**
 * Top-level orchestrator that sits outside the UI tree.
 * Manages the global JourneySession state and lifecycle transitions.
 */
export class JourneyLifecycleManager {
  private static instance: JourneyLifecycleManager;
  
  private currentSession: JourneySessionState | null = null;
  private navigationController: NavigationController | null = null;
  private stateChangeListeners: Array<(state: JourneySessionState | null) => void> = [];

  private constructor() {}

  static getInstance(): JourneyLifecycleManager {
    if (!JourneyLifecycleManager.instance) {
      JourneyLifecycleManager.instance = new JourneyLifecycleManager();
    }
    return JourneyLifecycleManager.instance;
  }

  /**
   * Called on app launch to attempt recovery of an interrupted journey
   */
  async initializeAndRecover(): Promise<JourneySessionState | null> {
    const recoveredSession = await SessionPersistenceEngine.loadActiveSession();
    if (recoveredSession) {
      this.currentSession = recoveredSession;
      this.notifyListeners();
      return recoveredSession;
    }
    return null;
  }

  subscribe(listener: (state: JourneySessionState | null) => void): () => void {
    this.stateChangeListeners.push(listener);
    return () => {
      this.stateChangeListeners = this.stateChangeListeners.filter(l => l !== listener);
    };
  }

  private notifyListeners() {
    this.stateChangeListeners.forEach(l => l(this.currentSession));
  }

  /**
   * Called when a user confirms a route from the Route Selection Screen
   */
  async confirmJourney(journey: JourneyObject): Promise<JourneySessionState> {
    const traceId = `trace_${Date.now()}_${Math.random().toString(36).substring(7)}`;
    this.currentSession = {
      sessionId: `sess_${Date.now()}`,
      traceId,
      lifecycleState: JourneyLifecycleState.CONFIRMED,
      activeJourney: journey,
      startedAt: null,
      completedAt: null,
      lastKnownLat: null,
      lastKnownLng: null,
      graphSnapshotVersion: journey.graph_snapshot_version,
      routingAlgorithmVersion: journey.routing_algorithm_version,
      backgroundMetadata: {
        trackingProfile: 'STATIONARY',
        lastBackgroundUpdate: null,
        lastNotificationSent: null,
        executionMode: 'FOREGROUND'
      }
    };
    
    await this.persistState();
    this.notifyListeners();
    return this.currentSession;
  }

  /**
   * Hooks into the NavigationController to begin active tracking
   */
  async startNavigation(controller: NavigationController) {
    if (!this.currentSession) throw new Error('No confirmed journey to navigate');
    
    this.navigationController = controller;
    this.currentSession.lifecycleState = JourneyLifecycleState.NAVIGATING;
    this.currentSession.startedAt = new Date().toISOString();
    
    BackgroundHealthMonitor.getInstance().startMonitoring();
    
    await this.persistState();
    this.notifyListeners();
  }

  /**
   * Called when NavigationController signals ARRIVED
   */
  async markCompleted() {
    if (!this.currentSession) return;
    
    this.currentSession.lifecycleState = JourneyLifecycleState.COMPLETED;
    this.currentSession.completedAt = new Date().toISOString();
    
    BackgroundHealthMonitor.getInstance().stopMonitoring();
    
    // In a real app, we might fire an API call here to save to backend history
    await this.archiveSession();
  }

  /**
   * Called when user explicitly abandons the journey
   */
  async abandonJourney() {
    if (!this.currentSession) return;
    
    this.currentSession.lifecycleState = JourneyLifecycleState.ABANDONED;
    if (this.navigationController) {
      this.navigationController.stop();
      this.navigationController = null;
    }
    
    BackgroundHealthMonitor.getInstance().stopMonitoring();
    
    await this.archiveSession();
  }

  /**
   * Internal mechanism to move the session from active memory to cold storage
   */
  private async archiveSession() {
    if (!this.currentSession) return;
    
    const finalState = { ...this.currentSession, lifecycleState: JourneyLifecycleState.ARCHIVED };
    // Pass to some HistoricalStorageEngine...
    
    // Clear active session
    await SessionPersistenceEngine.clearSession();
    this.currentSession = null;
    this.notifyListeners();
  }

  private async persistState() {
    if (this.currentSession) {
      await SessionPersistenceEngine.saveSession(this.currentSession);
    }
  }

  getCurrentSession(): JourneySessionState | null {
    return this.currentSession;
  }
}
