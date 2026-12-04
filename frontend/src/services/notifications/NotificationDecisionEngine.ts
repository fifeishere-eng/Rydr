import { NavigationEventBus, NavigationEventType } from '../navigation/NavigationEventBus';
import { AppLifecycleObserver, AppStateStatus } from '../background/AppLifecycleObserver';
import { NotificationManager, NotificationPriority } from './NotificationManager';
import { Instruction } from '../navigation/InstructionEngine';

export interface NotificationPolicy {
  minimumIntervalMs: number;
  duplicateWindowMs: number;
}

export class NotificationDecisionEngine {
  private static instance: NotificationDecisionEngine;
  private policy: NotificationPolicy = {
    minimumIntervalMs: 5000, // No more than 1 notification per 5 seconds
    duplicateWindowMs: 60000, // No identical notifications within 60 seconds
  };
  
  private lastNotificationTime: number = 0;
  private lastNotificationId: string | null = null;
  private lastNotificationTimeForId: Map<string, number> = new Map();

  private constructor() {
    this.subscribeToEvents();
  }

  static getInstance(): NotificationDecisionEngine {
    if (!this.instance) {
      this.instance = new NotificationDecisionEngine();
    }
    return this.instance;
  }

  private subscribeToEvents() {
    NavigationEventBus.subscribe(NavigationEventType.InstructionGenerated, (event) => {
      this.evaluateInstructionEvent(event.payload as Instruction);
    });

    NavigationEventBus.subscribe(NavigationEventType.OffRouteDetected, () => {
      this.evaluateOffRouteEvent();
    });
  }

  private evaluateInstructionEvent(instruction: Instruction) {
    const appState = AppLifecycleObserver.getInstance().getCurrentState();
    
    // If screen is active, don't spam notifications unless it's CRITICAL
    if (appState === AppStateStatus.ACTIVE) {
      return; 
    }

    // Determine priority
    let priority = NotificationPriority.NORMAL;
    if (instruction.primaryText.toLowerCase().includes('get off') || 
        instruction.primaryText.toLowerCase().includes('transfer now')) {
      priority = NotificationPriority.CRITICAL;
    } else if (instruction.primaryText.toLowerCase().includes('approaching')) {
      priority = NotificationPriority.HIGH;
    }

    // Enforce Policy
    const now = Date.now();
    const notificationId = `inst_${instruction.primaryText}`;
    
    // Check minimum interval (unless critical)
    if (priority !== NotificationPriority.CRITICAL && (now - this.lastNotificationTime < this.policy.minimumIntervalMs)) {
      console.log(`[NotificationDecisionEngine] Dropped notification due to minimumIntervalMs policy: ${instruction.primaryText}`);
      return;
    }

    // Check duplicate window
    const lastTimeForId = this.lastNotificationTimeForId.get(notificationId) || 0;
    if (now - lastTimeForId < this.policy.duplicateWindowMs) {
      console.log(`[NotificationDecisionEngine] Dropped duplicate notification: ${instruction.primaryText}`);
      return;
    }

    this.sendNotification(notificationId, {
      title: 'Rydr Navigation',
      body: instruction.primaryText,
      priority,
    });
  }

  private evaluateOffRouteEvent() {
    const appState = AppLifecycleObserver.getInstance().getCurrentState();
    if (appState === AppStateStatus.ACTIVE) return;

    this.sendNotification('off_route', {
      title: 'Off Route Detected',
      body: 'You seem to have deviated from your route. Tap to reroute.',
      priority: NotificationPriority.HIGH,
    });
  }

  private sendNotification(id: string, payload: any) {
    const now = Date.now();
    this.lastNotificationTime = now;
    this.lastNotificationId = id;
    this.lastNotificationTimeForId.set(id, now);

    NotificationManager.getInstance().sendLocalNotification(payload);
  }
}
