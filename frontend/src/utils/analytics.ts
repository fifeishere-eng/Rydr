type AnalyticsEvent = 
  | 'Dashboard_Viewed'
  | 'Search_Screen_Viewed'
  | 'Search_Started'
  | 'Search_Query_Submitted'
  | 'Autocomplete_Displayed'
  | 'Autocomplete_Selected'
  | 'Search_Result_Selected'
  | 'Saved_Location_Selected'
  | 'Recent_Search_Selected'
  | 'Search_Cancelled'
  | 'Search_Cleared'
  | 'Zero_Results_Returned'
  | 'Active_Journey_Resumed'
  | 'Current_Location_Requested'
  | 'Current_Location_Acquired'
  | 'Location_Accuracy_Level'
  | 'Manual_Location_Selected'
  | 'Permission_Denied'
  | 'GPS_Timeout'
  | 'Location_Retry'
  | 'Origin_Confirmed'
  | 'GPS_Provider_Used'
  | 'Time_To_First_Fix'
  | 'Number_Of_Retries'
  | 'Snap_To_Bus_Stop'
  | 'Custom_Origin_Created'
  | 'Origin_Resolution_Time'
  | 'Origin_Resolution_Failed'
  | 'Route_Requested'
  | 'Route_Generation_Time'
  | 'Candidate_Routes_Generated'
  | 'Route_Generation_Failed'
  | 'No_Route_Found'
  // Module 8: Route Selection
  | 'Route_Viewed'
  | 'Route_Details_Opened'
  | 'Route_Comparison_Completed'
  | 'Journey_Confirmation_Time';

export const AnalyticsTracker = {
  trackEvent: async (eventName: AnalyticsEvent | string, params?: Record<string, any>) => {
    if (__DEV__) {
      console.log(`[Analytics] Event: ${eventName}`, params || {});
    }
  }
};

export const Analytics = {
  logEvent: AnalyticsTracker.trackEvent
};
