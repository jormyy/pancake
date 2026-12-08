export type Json =
  | string
  | number
  | boolean
  | null
  | { [key: string]: Json | undefined }
  | Json[]

export type Database = {
  graphql_public: {
    Tables: {
      [_ in never]: never
    }
    Views: {
      [_ in never]: never
    }
    Functions: {
      graphql: {
        Args: {
          extensions?: Json
          operationName?: string
          query?: string
          variables?: Json
        }
        Returns: Json
      }
    }
    Enums: {
      [_ in never]: never
    }
    CompositeTypes: {
      [_ in never]: never
    }
  }
  public: {
    Tables: {
      backfill_game_attempts: {
        Row: {
          attempts: number
          created_at: string
          game_db_id: string | null
          game_key: string
          id: string
          job_id: string
          last_error: string | null
          season_year: number
          source: string
          status: string
          updated_at: string
        }
        Insert: {
          attempts?: number
          created_at?: string
          game_db_id?: string | null
          game_key: string
          id?: string
          job_id: string
          last_error?: string | null
          season_year: number
          source: string
          status: string
          updated_at?: string
        }
        Update: {
          attempts?: number
          created_at?: string
          game_db_id?: string | null
          game_key?: string
          id?: string
          job_id?: string
          last_error?: string | null
          season_year?: number
          source?: string
          status?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "backfill_game_attempts_game_db_id_fkey"
            columns: ["game_db_id"]
            isOneToOne: false
            referencedRelation: "nba_games"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "backfill_game_attempts_job_id_fkey"
            columns: ["job_id"]
            isOneToOne: false
            referencedRelation: "sync_jobs"
            referencedColumns: ["id"]
          },
        ]
      }
      bids: {
        Row: {
          amount: number
          id: string
          league_id: string | null
          member_id: string
          nomination_id: string
          placed_at: string
          to_taxi: boolean
        }
        Insert: {
          amount: number
          id?: string
          league_id?: string | null
          member_id: string
          nomination_id: string
          placed_at?: string
          to_taxi?: boolean
        }
        Update: {
          amount?: number
          id?: string
          league_id?: string | null
          member_id?: string
          nomination_id?: string
          placed_at?: string
          to_taxi?: boolean
        }
        Relationships: [
          {
            foreignKeyName: "bids_league_id_fkey"
            columns: ["league_id"]
            isOneToOne: false
            referencedRelation: "leagues"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "bids_league_id_fkey"
            columns: ["league_id"]
            isOneToOne: false
            referencedRelation: "v_fantasy_points"
            referencedColumns: ["league_id"]
          },
          {
            foreignKeyName: "bids_league_id_fkey"
            columns: ["league_id"]
            isOneToOne: false
            referencedRelation: "v_player_avg_fantasy_points"
            referencedColumns: ["league_id"]
          },
          {
            foreignKeyName: "bids_member_id_fkey"
            columns: ["member_id"]
            isOneToOne: false
            referencedRelation: "league_members"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "bids_nomination_id_fkey"
            columns: ["nomination_id"]
            isOneToOne: false
            referencedRelation: "nominations"
            referencedColumns: ["id"]
          },
        ]
      }
      draft_audit_logs: {
        Row: {
          action: string
          actor_user_id: string | null
          created_at: string
          draft_id: string
          id: string
          league_id: string
          metadata: Json
        }
        Insert: {
          action: string
          actor_user_id?: string | null
          created_at?: string
          draft_id: string
          id?: string
          league_id: string
          metadata?: Json
        }
        Update: {
          action?: string
          actor_user_id?: string | null
          created_at?: string
          draft_id?: string
          id?: string
          league_id?: string
          metadata?: Json
        }
        Relationships: [
          {
            foreignKeyName: "draft_audit_logs_draft_id_fkey"
            columns: ["draft_id"]
            isOneToOne: false
            referencedRelation: "drafts"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "draft_audit_logs_league_id_fkey"
            columns: ["league_id"]
            isOneToOne: false
            referencedRelation: "leagues"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "draft_audit_logs_league_id_fkey"
            columns: ["league_id"]
            isOneToOne: false
            referencedRelation: "v_fantasy_points"
            referencedColumns: ["league_id"]
          },
          {
            foreignKeyName: "draft_audit_logs_league_id_fkey"
            columns: ["league_id"]
            isOneToOne: false
            referencedRelation: "v_player_avg_fantasy_points"
            referencedColumns: ["league_id"]
          },
        ]
      }
      draft_budgets: {
        Row: {
          draft_id: string
          id: string
          initial_budget: number
          member_id: string
          remaining: number
        }
        Insert: {
          draft_id: string
          id?: string
          initial_budget: number
          member_id: string
          remaining: number
        }
        Update: {
          draft_id?: string
          id?: string
          initial_budget?: number
          member_id?: string
          remaining?: number
        }
        Relationships: [
          {
            foreignKeyName: "draft_budgets_draft_id_fkey"
            columns: ["draft_id"]
            isOneToOne: false
            referencedRelation: "drafts"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "draft_budgets_member_id_fkey"
            columns: ["member_id"]
            isOneToOne: false
            referencedRelation: "league_members"
            referencedColumns: ["id"]
          },
        ]
      }
      draft_orders: {
        Row: {
          draft_id: string
          id: string
          member_id: string
          position: number
        }
        Insert: {
          draft_id: string
          id?: string
          member_id: string
          position: number
        }
        Update: {
          draft_id?: string
          id?: string
          member_id?: string
          position?: number
        }
        Relationships: [
          {
            foreignKeyName: "draft_orders_draft_id_fkey"
            columns: ["draft_id"]
            isOneToOne: false
            referencedRelation: "drafts"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "draft_orders_member_id_fkey"
            columns: ["member_id"]
            isOneToOne: false
            referencedRelation: "league_members"
            referencedColumns: ["id"]
          },
        ]
      }
      draft_pick_swaps: {
        Row: {
          counterparty_member_id: string
          counterparty_overall_pick: number | null
          created_at: string
          draft_id: string | null
          holder_member_id: string
          holder_overall_pick: number | null
          id: string
          league_id: string
          resolved_at: string | null
          round: number
          season_year: number
          status: string
        }
        Insert: {
          counterparty_member_id: string
          counterparty_overall_pick?: number | null
          created_at?: string
          draft_id?: string | null
          holder_member_id: string
          holder_overall_pick?: number | null
          id?: string
          league_id: string
          resolved_at?: string | null
          round: number
          season_year: number
          status?: string
        }
        Update: {
          counterparty_member_id?: string
          counterparty_overall_pick?: number | null
          created_at?: string
          draft_id?: string | null
          holder_member_id?: string
          holder_overall_pick?: number | null
          id?: string
          league_id?: string
          resolved_at?: string | null
          round?: number
          season_year?: number
          status?: string
        }
        Relationships: [
          {
            foreignKeyName: "draft_pick_swaps_counterparty_member_id_fkey"
            columns: ["counterparty_member_id"]
            isOneToOne: false
            referencedRelation: "league_members"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "draft_pick_swaps_draft_id_fkey"
            columns: ["draft_id"]
            isOneToOne: false
            referencedRelation: "drafts"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "draft_pick_swaps_holder_member_id_fkey"
            columns: ["holder_member_id"]
            isOneToOne: false
            referencedRelation: "league_members"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "draft_pick_swaps_league_id_fkey"
            columns: ["league_id"]
            isOneToOne: false
            referencedRelation: "leagues"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "draft_pick_swaps_league_id_fkey"
            columns: ["league_id"]
            isOneToOne: false
            referencedRelation: "v_fantasy_points"
            referencedColumns: ["league_id"]
          },
          {
            foreignKeyName: "draft_pick_swaps_league_id_fkey"
            columns: ["league_id"]
            isOneToOne: false
            referencedRelation: "v_player_avg_fantasy_points"
            referencedColumns: ["league_id"]
          },
        ]
      }
      draft_picks: {
        Row: {
          created_at: string
          current_owner_id: string
          id: string
          is_used: boolean
          league_id: string
          original_owner_id: string
          predicted_at: string | null
          predicted_tier_odds: Json | null
          predicted_trade_value: number | null
          predicted_value_bands: Json | null
          prediction_details: Json | null
          prediction_source_sha256: string | null
          prediction_version: string | null
          rookie_draft_id: string | null
          round: number
          season_year: number
          used_at: string | null
        }
        Insert: {
          created_at?: string
          current_owner_id: string
          id?: string
          is_used?: boolean
          league_id: string
          original_owner_id: string
          predicted_at?: string | null
          predicted_tier_odds?: Json | null
          predicted_trade_value?: number | null
          predicted_value_bands?: Json | null
          prediction_details?: Json | null
          prediction_source_sha256?: string | null
          prediction_version?: string | null
          rookie_draft_id?: string | null
          round: number
          season_year: number
          used_at?: string | null
        }
        Update: {
          created_at?: string
          current_owner_id?: string
          id?: string
          is_used?: boolean
          league_id?: string
          original_owner_id?: string
          predicted_at?: string | null
          predicted_tier_odds?: Json | null
          predicted_trade_value?: number | null
          predicted_value_bands?: Json | null
          prediction_details?: Json | null
          prediction_source_sha256?: string | null
          prediction_version?: string | null
          rookie_draft_id?: string | null
          round?: number
          season_year?: number
          used_at?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "draft_picks_current_owner_id_fkey"
            columns: ["current_owner_id"]
            isOneToOne: false
            referencedRelation: "league_members"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "draft_picks_league_id_fkey"
            columns: ["league_id"]
            isOneToOne: false
            referencedRelation: "leagues"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "draft_picks_league_id_fkey"
            columns: ["league_id"]
            isOneToOne: false
            referencedRelation: "v_fantasy_points"
            referencedColumns: ["league_id"]
          },
          {
            foreignKeyName: "draft_picks_league_id_fkey"
            columns: ["league_id"]
            isOneToOne: false
            referencedRelation: "v_player_avg_fantasy_points"
            referencedColumns: ["league_id"]
          },
          {
            foreignKeyName: "draft_picks_original_owner_id_fkey"
            columns: ["original_owner_id"]
            isOneToOne: false
            referencedRelation: "league_members"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "draft_picks_rookie_draft_id_fkey"
            columns: ["rookie_draft_id"]
            isOneToOne: false
            referencedRelation: "drafts"
            referencedColumns: ["id"]
          },
        ]
      }
      draft_room_members: {
        Row: {
          draft_id: string
          joined_at: string
          member_id: string
        }
        Insert: {
          draft_id: string
          joined_at?: string
          member_id: string
        }
        Update: {
          draft_id?: string
          joined_at?: string
          member_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "draft_room_members_draft_id_fkey"
            columns: ["draft_id"]
            isOneToOne: false
            referencedRelation: "drafts"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "draft_room_members_member_id_fkey"
            columns: ["member_id"]
            isOneToOne: false
            referencedRelation: "league_members"
            referencedColumns: ["id"]
          },
        ]
      }
      drafts: {
        Row: {
          budget_per_team: number | null
          completed_at: string | null
          created_at: string
          created_by_member_id: string | null
          current_nomination_order: number
          draft_type: Database["public"]["Enums"]["draft_type"]
          id: string
          is_mock: boolean
          league_id: string
          league_season_id: string
          nomination_order_mode: string
          order_seed: string
          pause_reason: string | null
          paused_at: string | null
          pick_timer_seconds: number
          rookie_draft_order: string
          room_name: string | null
          rounds: number | null
          scheduled_at: string | null
          started_at: string | null
          status: Database["public"]["Enums"]["draft_status"]
          timer_expiry_behavior: string
          timer_paused_remaining_seconds: number | null
        }
        Insert: {
          budget_per_team?: number | null
          completed_at?: string | null
          created_at?: string
          created_by_member_id?: string | null
          current_nomination_order?: number
          draft_type?: Database["public"]["Enums"]["draft_type"]
          id?: string
          is_mock?: boolean
          league_id: string
          league_season_id: string
          nomination_order_mode?: string
          order_seed?: string
          pause_reason?: string | null
          paused_at?: string | null
          pick_timer_seconds?: number
          rookie_draft_order?: string
          room_name?: string | null
          rounds?: number | null
          scheduled_at?: string | null
          started_at?: string | null
          status?: Database["public"]["Enums"]["draft_status"]
          timer_expiry_behavior?: string
          timer_paused_remaining_seconds?: number | null
        }
        Update: {
          budget_per_team?: number | null
          completed_at?: string | null
          created_at?: string
          created_by_member_id?: string | null
          current_nomination_order?: number
          draft_type?: Database["public"]["Enums"]["draft_type"]
          id?: string
          is_mock?: boolean
          league_id?: string
          league_season_id?: string
          nomination_order_mode?: string
          order_seed?: string
          pause_reason?: string | null
          paused_at?: string | null
          pick_timer_seconds?: number
          rookie_draft_order?: string
          room_name?: string | null
          rounds?: number | null
          scheduled_at?: string | null
          started_at?: string | null
          status?: Database["public"]["Enums"]["draft_status"]
          timer_expiry_behavior?: string
          timer_paused_remaining_seconds?: number | null
        }
        Relationships: [
          {
            foreignKeyName: "drafts_created_by_member_id_fkey"
            columns: ["created_by_member_id"]
            isOneToOne: false
            referencedRelation: "league_members"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "drafts_league_id_fkey"
            columns: ["league_id"]
            isOneToOne: false
            referencedRelation: "leagues"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "drafts_league_id_fkey"
            columns: ["league_id"]
            isOneToOne: false
            referencedRelation: "v_fantasy_points"
            referencedColumns: ["league_id"]
          },
          {
            foreignKeyName: "drafts_league_id_fkey"
            columns: ["league_id"]
            isOneToOne: false
            referencedRelation: "v_player_avg_fantasy_points"
            referencedColumns: ["league_id"]
          },
          {
            foreignKeyName: "drafts_league_season_id_fkey"
            columns: ["league_season_id"]
            isOneToOne: false
            referencedRelation: "league_seasons"
            referencedColumns: ["id"]
          },
        ]
      }
      dynasty_news: {
        Row: {
          created_at: string
          id: string
          player_id: string | null
          published_at: string
          source: string
          summary: string
          title: string
          url: string | null
        }
        Insert: {
          created_at?: string
          id?: string
          player_id?: string | null
          published_at?: string
          source: string
          summary: string
          title: string
          url?: string | null
        }
        Update: {
          created_at?: string
          id?: string
          player_id?: string | null
          published_at?: string
          source?: string
          summary?: string
          title?: string
          url?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "dynasty_news_player_id_fkey"
            columns: ["player_id"]
            isOneToOne: false
            referencedRelation: "players"
            referencedColumns: ["id"]
          },
        ]
      }
      dynasty_pick_values: {
        Row: {
          derived: boolean
          draft_year: number
          fetched_at: string
          round: number
          source: string
          tier: string
          trade_value: number
        }
        Insert: {
          derived: boolean
          draft_year: number
          fetched_at: string
          round: number
          source?: string
          tier: string
          trade_value: number
        }
        Update: {
          derived?: boolean
          draft_year?: number
          fetched_at?: string
          round?: number
          source?: string
          tier?: string
          trade_value?: number
        }
        Relationships: []
      }
      dynasty_rankings: {
        Row: {
          age: number | null
          assists: number | null
          blocks: number | null
          comment: string | null
          created_at: string
          fetched_at: string
          field_goal_pct: number | null
          free_throw_pct: number | null
          games_played: number | null
          id: string
          player_id: string | null
          points: number | null
          rank_change: number
          rebounds: number | null
          scoring_format: string
          source: string
          source_metadata: Json
          source_player_id: string | null
          source_player_name: string
          source_positions: string[]
          source_rank: number
          source_team: string | null
          source_url: string | null
          steals: number | null
          three_pointers_made: number | null
          trade_value: number | null
          turnovers: number | null
          updated_at: string
        }
        Insert: {
          age?: number | null
          assists?: number | null
          blocks?: number | null
          comment?: string | null
          created_at?: string
          fetched_at?: string
          field_goal_pct?: number | null
          free_throw_pct?: number | null
          games_played?: number | null
          id?: string
          player_id?: string | null
          points?: number | null
          rank_change?: number
          rebounds?: number | null
          scoring_format?: string
          source: string
          source_metadata?: Json
          source_player_id?: string | null
          source_player_name: string
          source_positions?: string[]
          source_rank: number
          source_team?: string | null
          source_url?: string | null
          steals?: number | null
          three_pointers_made?: number | null
          trade_value?: number | null
          turnovers?: number | null
          updated_at?: string
        }
        Update: {
          age?: number | null
          assists?: number | null
          blocks?: number | null
          comment?: string | null
          created_at?: string
          fetched_at?: string
          field_goal_pct?: number | null
          free_throw_pct?: number | null
          games_played?: number | null
          id?: string
          player_id?: string | null
          points?: number | null
          rank_change?: number
          rebounds?: number | null
          scoring_format?: string
          source?: string
          source_metadata?: Json
          source_player_id?: string | null
          source_player_name?: string
          source_positions?: string[]
          source_rank?: number
          source_team?: string | null
          source_url?: string | null
          steals?: number | null
          three_pointers_made?: number | null
          trade_value?: number | null
          turnovers?: number | null
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "dynasty_rankings_player_id_fkey"
            columns: ["player_id"]
            isOneToOne: false
            referencedRelation: "players"
            referencedColumns: ["id"]
          },
        ]
      }
      edge_invocations: {
        Row: {
          dispatch_claimed_at: string | null
          dispatch_job_key: string | null
          dispatch_period_key: string | null
          error_message: string | null
          function_name: string
          id: number
          invocation_key: string | null
          queued_at: string
          reconciled_at: string | null
          request_id: number | null
          status_code: number | null
          sync_run_id: string | null
          work_item_id: number | null
          work_lease_token: string | null
          worker_finished_at: string | null
          worker_started_at: string | null
          worker_status: string | null
        }
        Insert: {
          dispatch_claimed_at?: string | null
          dispatch_job_key?: string | null
          dispatch_period_key?: string | null
          error_message?: string | null
          function_name: string
          id?: never
          invocation_key?: string | null
          queued_at?: string
          reconciled_at?: string | null
          request_id?: number | null
          status_code?: number | null
          sync_run_id?: string | null
          work_item_id?: number | null
          work_lease_token?: string | null
          worker_finished_at?: string | null
          worker_started_at?: string | null
          worker_status?: string | null
        }
        Update: {
          dispatch_claimed_at?: string | null
          dispatch_job_key?: string | null
          dispatch_period_key?: string | null
          error_message?: string | null
          function_name?: string
          id?: never
          invocation_key?: string | null
          queued_at?: string
          reconciled_at?: string | null
          request_id?: number | null
          status_code?: number | null
          sync_run_id?: string | null
          work_item_id?: number | null
          work_lease_token?: string | null
          worker_finished_at?: string | null
          worker_started_at?: string | null
          worker_status?: string | null
        }
        Relationships: []
      }
      edge_invocations_default: {
        Row: {
          dispatch_claimed_at: string | null
          dispatch_job_key: string | null
          dispatch_period_key: string | null
          error_message: string | null
          function_name: string
          id: number
          invocation_key: string | null
          queued_at: string
          reconciled_at: string | null
          request_id: number | null
          status_code: number | null
          sync_run_id: string | null
          work_item_id: number | null
          work_lease_token: string | null
          worker_finished_at: string | null
          worker_started_at: string | null
          worker_status: string | null
        }
        Insert: {
          dispatch_claimed_at?: string | null
          dispatch_job_key?: string | null
          dispatch_period_key?: string | null
          error_message?: string | null
          function_name: string
          id?: never
          invocation_key?: string | null
          queued_at?: string
          reconciled_at?: string | null
          request_id?: number | null
          status_code?: number | null
          sync_run_id?: string | null
          work_item_id?: number | null
          work_lease_token?: string | null
          worker_finished_at?: string | null
          worker_started_at?: string | null
          worker_status?: string | null
        }
        Update: {
          dispatch_claimed_at?: string | null
          dispatch_job_key?: string | null
          dispatch_period_key?: string | null
          error_message?: string | null
          function_name?: string
          id?: never
          invocation_key?: string | null
          queued_at?: string
          reconciled_at?: string | null
          request_id?: number | null
          status_code?: number | null
          sync_run_id?: string | null
          work_item_id?: number | null
          work_lease_token?: string | null
          worker_finished_at?: string | null
          worker_started_at?: string | null
          worker_status?: string | null
        }
        Relationships: []
      }
      edge_invocations_y2026m11: {
        Row: {
          dispatch_claimed_at: string | null
          dispatch_job_key: string | null
          dispatch_period_key: string | null
          error_message: string | null
          function_name: string
          id: number
          invocation_key: string | null
          queued_at: string
          reconciled_at: string | null
          request_id: number | null
          status_code: number | null
          sync_run_id: string | null
          work_item_id: number | null
          work_lease_token: string | null
          worker_finished_at: string | null
          worker_started_at: string | null
          worker_status: string | null
        }
        Insert: {
          dispatch_claimed_at?: string | null
          dispatch_job_key?: string | null
          dispatch_period_key?: string | null
          error_message?: string | null
          function_name: string
          id?: never
          invocation_key?: string | null
          queued_at?: string
          reconciled_at?: string | null
          request_id?: number | null
          status_code?: number | null
          sync_run_id?: string | null
          work_item_id?: number | null
          work_lease_token?: string | null
          worker_finished_at?: string | null
          worker_started_at?: string | null
          worker_status?: string | null
        }
        Update: {
          dispatch_claimed_at?: string | null
          dispatch_job_key?: string | null
          dispatch_period_key?: string | null
          error_message?: string | null
          function_name?: string
          id?: never
          invocation_key?: string | null
          queued_at?: string
          reconciled_at?: string | null
          request_id?: number | null
          status_code?: number | null
          sync_run_id?: string | null
          work_item_id?: number | null
          work_lease_token?: string | null
          worker_finished_at?: string | null
          worker_started_at?: string | null
          worker_status?: string | null
        }
        Relationships: []
      }
      edge_invocations_y2026m12: {
        Row: {
          dispatch_claimed_at: string | null
          dispatch_job_key: string | null
          dispatch_period_key: string | null
          error_message: string | null
          function_name: string
          id: number
          invocation_key: string | null
          queued_at: string
          reconciled_at: string | null
          request_id: number | null
          status_code: number | null
          sync_run_id: string | null
          work_item_id: number | null
          work_lease_token: string | null
          worker_finished_at: string | null
          worker_started_at: string | null
          worker_status: string | null
        }
        Insert: {
          dispatch_claimed_at?: string | null
          dispatch_job_key?: string | null
          dispatch_period_key?: string | null
          error_message?: string | null
          function_name: string
          id?: never
          invocation_key?: string | null
          queued_at?: string
          reconciled_at?: string | null
          request_id?: number | null
          status_code?: number | null
          sync_run_id?: string | null
          work_item_id?: number | null
          work_lease_token?: string | null
          worker_finished_at?: string | null
          worker_started_at?: string | null
          worker_status?: string | null
        }
        Update: {
          dispatch_claimed_at?: string | null
          dispatch_job_key?: string | null
          dispatch_period_key?: string | null
          error_message?: string | null
          function_name?: string
          id?: never
          invocation_key?: string | null
          queued_at?: string
          reconciled_at?: string | null
          request_id?: number | null
          status_code?: number | null
          sync_run_id?: string | null
          work_item_id?: number | null
          work_lease_token?: string | null
          worker_finished_at?: string | null
          worker_started_at?: string | null
          worker_status?: string | null
        }
        Relationships: []
      }
      edge_invocations_y2027m01: {
        Row: {
          dispatch_claimed_at: string | null
          dispatch_job_key: string | null
          dispatch_period_key: string | null
          error_message: string | null
          function_name: string
          id: number
          invocation_key: string | null
          queued_at: string
          reconciled_at: string | null
          request_id: number | null
          status_code: number | null
          sync_run_id: string | null
          work_item_id: number | null
          work_lease_token: string | null
          worker_finished_at: string | null
          worker_started_at: string | null
          worker_status: string | null
        }
        Insert: {
          dispatch_claimed_at?: string | null
          dispatch_job_key?: string | null
          dispatch_period_key?: string | null
          error_message?: string | null
          function_name: string
          id?: never
          invocation_key?: string | null
          queued_at?: string
          reconciled_at?: string | null
          request_id?: number | null
          status_code?: number | null
          sync_run_id?: string | null
          work_item_id?: number | null
          work_lease_token?: string | null
          worker_finished_at?: string | null
          worker_started_at?: string | null
          worker_status?: string | null
        }
        Update: {
          dispatch_claimed_at?: string | null
          dispatch_job_key?: string | null
          dispatch_period_key?: string | null
          error_message?: string | null
          function_name?: string
          id?: never
          invocation_key?: string | null
          queued_at?: string
          reconciled_at?: string | null
          request_id?: number | null
          status_code?: number | null
          sync_run_id?: string | null
          work_item_id?: number | null
          work_lease_token?: string | null
          worker_finished_at?: string | null
          worker_started_at?: string | null
          worker_status?: string | null
        }
        Relationships: []
      }
      faab_balances: {
        Row: {
          balance: number
          id: string
          league_id: string
          league_season_id: string
          member_id: string
          updated_at: string
        }
        Insert: {
          balance: number
          id?: string
          league_id: string
          league_season_id: string
          member_id: string
          updated_at?: string
        }
        Update: {
          balance?: number
          id?: string
          league_id?: string
          league_season_id?: string
          member_id?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "faab_balances_league_id_fkey"
            columns: ["league_id"]
            isOneToOne: false
            referencedRelation: "leagues"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "faab_balances_league_id_fkey"
            columns: ["league_id"]
            isOneToOne: false
            referencedRelation: "v_fantasy_points"
            referencedColumns: ["league_id"]
          },
          {
            foreignKeyName: "faab_balances_league_id_fkey"
            columns: ["league_id"]
            isOneToOne: false
            referencedRelation: "v_player_avg_fantasy_points"
            referencedColumns: ["league_id"]
          },
          {
            foreignKeyName: "faab_balances_league_season_id_fkey"
            columns: ["league_season_id"]
            isOneToOne: false
            referencedRelation: "league_seasons"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "faab_balances_member_id_fkey"
            columns: ["member_id"]
            isOneToOne: false
            referencedRelation: "league_members"
            referencedColumns: ["id"]
          },
        ]
      }
      fantasypros_projection_rows: {
        Row: {
          assists: number | null
          blocks: number | null
          created_at: string
          fetched_at: string
          field_goal_pct: number | null
          free_throw_pct: number | null
          games_played: number | null
          id: string
          match_reason: string | null
          match_status: string
          minutes: number | null
          normalized_player_name: string
          player_id: string | null
          points: number | null
          projection_date: string | null
          projection_type: string
          raw_player_cell: string | null
          raw_stats: Json
          rebounds: number | null
          run_id: string
          season_year: number | null
          source_opponent: string | null
          source_player_name: string
          source_positions: string[]
          source_row_number: number
          source_status: string | null
          source_team: string | null
          source_url: string
          steals: number | null
          three_pointers_made: number | null
          turnovers: number | null
          week_number: number | null
        }
        Insert: {
          assists?: number | null
          blocks?: number | null
          created_at?: string
          fetched_at: string
          field_goal_pct?: number | null
          free_throw_pct?: number | null
          games_played?: number | null
          id?: string
          match_reason?: string | null
          match_status: string
          minutes?: number | null
          normalized_player_name: string
          player_id?: string | null
          points?: number | null
          projection_date?: string | null
          projection_type: string
          raw_player_cell?: string | null
          raw_stats?: Json
          rebounds?: number | null
          run_id: string
          season_year?: number | null
          source_opponent?: string | null
          source_player_name: string
          source_positions?: string[]
          source_row_number: number
          source_status?: string | null
          source_team?: string | null
          source_url: string
          steals?: number | null
          three_pointers_made?: number | null
          turnovers?: number | null
          week_number?: number | null
        }
        Update: {
          assists?: number | null
          blocks?: number | null
          created_at?: string
          fetched_at?: string
          field_goal_pct?: number | null
          free_throw_pct?: number | null
          games_played?: number | null
          id?: string
          match_reason?: string | null
          match_status?: string
          minutes?: number | null
          normalized_player_name?: string
          player_id?: string | null
          points?: number | null
          projection_date?: string | null
          projection_type?: string
          raw_player_cell?: string | null
          raw_stats?: Json
          rebounds?: number | null
          run_id?: string
          season_year?: number | null
          source_opponent?: string | null
          source_player_name?: string
          source_positions?: string[]
          source_row_number?: number
          source_status?: string | null
          source_team?: string | null
          source_url?: string
          steals?: number | null
          three_pointers_made?: number | null
          turnovers?: number | null
          week_number?: number | null
        }
        Relationships: [
          {
            foreignKeyName: "fantasypros_projection_rows_player_id_fkey"
            columns: ["player_id"]
            isOneToOne: false
            referencedRelation: "players"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "fantasypros_projection_rows_run_id_fkey"
            columns: ["run_id"]
            isOneToOne: false
            referencedRelation: "projection_sync_runs"
            referencedColumns: ["id"]
          },
        ]
      }
      game_calendar_corrections: {
        Row: {
          game_date: string
          game_id: string
          season_year: number
          updated_at: string
        }
        Insert: {
          game_date: string
          game_id: string
          season_year: number
          updated_at?: string
        }
        Update: {
          game_date?: string
          game_id?: string
          season_year?: number
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "game_calendar_corrections_game_id_fkey"
            columns: ["game_id"]
            isOneToOne: false
            referencedRelation: "nba_games"
            referencedColumns: ["id"]
          },
        ]
      }
      league_activity: {
        Row: {
          actor_member_id: string | null
          body: string | null
          created_at: string
          event_type: string
          id: string
          league_id: string
          league_season_id: string | null
          metadata: Json
          related_claim_id: string | null
          related_player_id: string | null
          related_trade_id: string | null
          target_member_id: string | null
          title: string
          visibility: Database["public"]["Enums"]["activity_visibility"]
        }
        Insert: {
          actor_member_id?: string | null
          body?: string | null
          created_at?: string
          event_type: string
          id?: string
          league_id: string
          league_season_id?: string | null
          metadata?: Json
          related_claim_id?: string | null
          related_player_id?: string | null
          related_trade_id?: string | null
          target_member_id?: string | null
          title: string
          visibility: Database["public"]["Enums"]["activity_visibility"]
        }
        Update: {
          actor_member_id?: string | null
          body?: string | null
          created_at?: string
          event_type?: string
          id?: string
          league_id?: string
          league_season_id?: string | null
          metadata?: Json
          related_claim_id?: string | null
          related_player_id?: string | null
          related_trade_id?: string | null
          target_member_id?: string | null
          title?: string
          visibility?: Database["public"]["Enums"]["activity_visibility"]
        }
        Relationships: [
          {
            foreignKeyName: "league_activity_actor_member_id_fkey"
            columns: ["actor_member_id"]
            isOneToOne: false
            referencedRelation: "league_members"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "league_activity_league_id_fkey"
            columns: ["league_id"]
            isOneToOne: false
            referencedRelation: "leagues"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "league_activity_league_id_fkey"
            columns: ["league_id"]
            isOneToOne: false
            referencedRelation: "v_fantasy_points"
            referencedColumns: ["league_id"]
          },
          {
            foreignKeyName: "league_activity_league_id_fkey"
            columns: ["league_id"]
            isOneToOne: false
            referencedRelation: "v_player_avg_fantasy_points"
            referencedColumns: ["league_id"]
          },
          {
            foreignKeyName: "league_activity_league_season_id_fkey"
            columns: ["league_season_id"]
            isOneToOne: false
            referencedRelation: "league_seasons"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "league_activity_related_claim_id_fkey"
            columns: ["related_claim_id"]
            isOneToOne: false
            referencedRelation: "waiver_claims"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "league_activity_related_player_id_fkey"
            columns: ["related_player_id"]
            isOneToOne: false
            referencedRelation: "players"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "league_activity_related_trade_id_fkey"
            columns: ["related_trade_id"]
            isOneToOne: false
            referencedRelation: "trades"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "league_activity_target_member_id_fkey"
            columns: ["target_member_id"]
            isOneToOne: false
            referencedRelation: "league_members"
            referencedColumns: ["id"]
          },
        ]
      }
      league_announcements: {
        Row: {
          author_member_id: string | null
          body: string
          id: string
          league_id: string
          published_at: string
        }
        Insert: {
          author_member_id?: string | null
          body: string
          id: string
          league_id: string
          published_at?: string
        }
        Update: {
          author_member_id?: string | null
          body?: string
          id?: string
          league_id?: string
          published_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "league_announcements_author_member_id_fkey"
            columns: ["author_member_id"]
            isOneToOne: false
            referencedRelation: "league_members"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "league_announcements_league_id_fkey"
            columns: ["league_id"]
            isOneToOne: false
            referencedRelation: "leagues"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "league_announcements_league_id_fkey"
            columns: ["league_id"]
            isOneToOne: false
            referencedRelation: "v_fantasy_points"
            referencedColumns: ["league_id"]
          },
          {
            foreignKeyName: "league_announcements_league_id_fkey"
            columns: ["league_id"]
            isOneToOne: false
            referencedRelation: "v_player_avg_fantasy_points"
            referencedColumns: ["league_id"]
          },
        ]
      }
      league_audit_logs: {
        Row: {
          action: string
          actor_user_id: string | null
          created_at: string
          id: string
          league_id: string
          metadata: Json
        }
        Insert: {
          action: string
          actor_user_id?: string | null
          created_at?: string
          id?: string
          league_id: string
          metadata?: Json
        }
        Update: {
          action?: string
          actor_user_id?: string | null
          created_at?: string
          id?: string
          league_id?: string
          metadata?: Json
        }
        Relationships: [
          {
            foreignKeyName: "league_audit_logs_actor_user_id_fkey"
            columns: ["actor_user_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "league_audit_logs_league_id_fkey"
            columns: ["league_id"]
            isOneToOne: false
            referencedRelation: "leagues"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "league_audit_logs_league_id_fkey"
            columns: ["league_id"]
            isOneToOne: false
            referencedRelation: "v_fantasy_points"
            referencedColumns: ["league_id"]
          },
          {
            foreignKeyName: "league_audit_logs_league_id_fkey"
            columns: ["league_id"]
            isOneToOne: false
            referencedRelation: "v_player_avg_fantasy_points"
            referencedColumns: ["league_id"]
          },
        ]
      }
      league_change_hints: {
        Row: {
          details: Json | null
          league_id: string
          revision: number
          scopes: Json | null
          topic: string
          updated_at: string
        }
        Insert: {
          details?: Json | null
          league_id: string
          revision: number
          scopes?: Json | null
          topic: string
          updated_at?: string
        }
        Update: {
          details?: Json | null
          league_id?: string
          revision?: number
          scopes?: Json | null
          topic?: string
          updated_at?: string
        }
        Relationships: []
      }
      league_changes: {
        Row: {
          created_at: string
          league_id: string
          scope: Json
          topic: string
          version: number
        }
        Insert: {
          created_at?: string
          league_id: string
          scope?: Json
          topic: string
          version: number
        }
        Update: {
          created_at?: string
          league_id?: string
          scope?: Json
          topic?: string
          version?: number
        }
        Relationships: [
          {
            foreignKeyName: "league_changes_league_id_fkey"
            columns: ["league_id"]
            isOneToOne: false
            referencedRelation: "league_versions"
            referencedColumns: ["league_id"]
          },
        ]
      }
      league_events: {
        Row: {
          created_at: string
          detail: Json
          id: number
          kind: string
          league_id: string | null
          member_id: string | null
          summary: string
        }
        Insert: {
          created_at?: string
          detail?: Json
          id?: never
          kind: string
          league_id?: string | null
          member_id?: string | null
          summary: string
        }
        Update: {
          created_at?: string
          detail?: Json
          id?: never
          kind?: string
          league_id?: string | null
          member_id?: string | null
          summary?: string
        }
        Relationships: [
          {
            foreignKeyName: "league_events_league_id_fkey"
            columns: ["league_id"]
            isOneToOne: false
            referencedRelation: "leagues"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "league_events_league_id_fkey"
            columns: ["league_id"]
            isOneToOne: false
            referencedRelation: "v_fantasy_points"
            referencedColumns: ["league_id"]
          },
          {
            foreignKeyName: "league_events_league_id_fkey"
            columns: ["league_id"]
            isOneToOne: false
            referencedRelation: "v_player_avg_fantasy_points"
            referencedColumns: ["league_id"]
          },
          {
            foreignKeyName: "league_events_member_id_fkey"
            columns: ["member_id"]
            isOneToOne: false
            referencedRelation: "league_members"
            referencedColumns: ["id"]
          },
        ]
      }
      league_events_default: {
        Row: {
          created_at: string
          detail: Json
          id: number
          kind: string
          league_id: string | null
          member_id: string | null
          summary: string
        }
        Insert: {
          created_at?: string
          detail?: Json
          id?: never
          kind: string
          league_id?: string | null
          member_id?: string | null
          summary: string
        }
        Update: {
          created_at?: string
          detail?: Json
          id?: never
          kind?: string
          league_id?: string | null
          member_id?: string | null
          summary?: string
        }
        Relationships: []
      }
      league_events_y2026m11: {
        Row: {
          created_at: string
          detail: Json
          id: number
          kind: string
          league_id: string | null
          member_id: string | null
          summary: string
        }
        Insert: {
          created_at?: string
          detail?: Json
          id?: never
          kind: string
          league_id?: string | null
          member_id?: string | null
          summary: string
        }
        Update: {
          created_at?: string
          detail?: Json
          id?: never
          kind?: string
          league_id?: string | null
          member_id?: string | null
          summary?: string
        }
        Relationships: []
      }
      league_events_y2026m12: {
        Row: {
          created_at: string
          detail: Json
          id: number
          kind: string
          league_id: string | null
          member_id: string | null
          summary: string
        }
        Insert: {
          created_at?: string
          detail?: Json
          id?: never
          kind: string
          league_id?: string | null
          member_id?: string | null
          summary: string
        }
        Update: {
          created_at?: string
          detail?: Json
          id?: never
          kind?: string
          league_id?: string | null
          member_id?: string | null
          summary?: string
        }
        Relationships: []
      }
      league_events_y2027m01: {
        Row: {
          created_at: string
          detail: Json
          id: number
          kind: string
          league_id: string | null
          member_id: string | null
          summary: string
        }
        Insert: {
          created_at?: string
          detail?: Json
          id?: never
          kind: string
          league_id?: string | null
          member_id?: string | null
          summary: string
        }
        Update: {
          created_at?: string
          detail?: Json
          id?: never
          kind?: string
          league_id?: string | null
          member_id?: string | null
          summary?: string
        }
        Relationships: []
      }
      league_member_taxi_exits: {
        Row: {
          exited_at: string
          league_id: string
          member_id: string
          player_id: string
        }
        Insert: {
          exited_at?: string
          league_id: string
          member_id: string
          player_id: string
        }
        Update: {
          exited_at?: string
          league_id?: string
          member_id?: string
          player_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "league_member_taxi_exits_league_id_fkey"
            columns: ["league_id"]
            isOneToOne: false
            referencedRelation: "leagues"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "league_member_taxi_exits_league_id_fkey"
            columns: ["league_id"]
            isOneToOne: false
            referencedRelation: "v_fantasy_points"
            referencedColumns: ["league_id"]
          },
          {
            foreignKeyName: "league_member_taxi_exits_league_id_fkey"
            columns: ["league_id"]
            isOneToOne: false
            referencedRelation: "v_player_avg_fantasy_points"
            referencedColumns: ["league_id"]
          },
          {
            foreignKeyName: "league_member_taxi_exits_league_id_member_id_fkey"
            columns: ["league_id", "member_id"]
            isOneToOne: false
            referencedRelation: "league_members"
            referencedColumns: ["league_id", "id"]
          },
          {
            foreignKeyName: "league_member_taxi_exits_player_id_fkey"
            columns: ["player_id"]
            isOneToOne: false
            referencedRelation: "players"
            referencedColumns: ["id"]
          },
        ]
      }
      league_members: {
        Row: {
          id: string
          joined_at: string
          league_id: string
          role: Database["public"]["Enums"]["league_member_role"]
          team_name: string | null
          user_id: string
        }
        Insert: {
          id?: string
          joined_at?: string
          league_id: string
          role?: Database["public"]["Enums"]["league_member_role"]
          team_name?: string | null
          user_id: string
        }
        Update: {
          id?: string
          joined_at?: string
          league_id?: string
          role?: Database["public"]["Enums"]["league_member_role"]
          team_name?: string | null
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "league_members_league_id_fkey"
            columns: ["league_id"]
            isOneToOne: false
            referencedRelation: "leagues"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "league_members_league_id_fkey"
            columns: ["league_id"]
            isOneToOne: false
            referencedRelation: "v_fantasy_points"
            referencedColumns: ["league_id"]
          },
          {
            foreignKeyName: "league_members_league_id_fkey"
            columns: ["league_id"]
            isOneToOne: false
            referencedRelation: "v_player_avg_fantasy_points"
            referencedColumns: ["league_id"]
          },
          {
            foreignKeyName: "league_members_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      league_player_taxi_exits: {
        Row: {
          exited_at: string
          league_id: string
          player_id: string
        }
        Insert: {
          exited_at?: string
          league_id: string
          player_id: string
        }
        Update: {
          exited_at?: string
          league_id?: string
          player_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "league_player_taxi_exits_league_id_fkey"
            columns: ["league_id"]
            isOneToOne: false
            referencedRelation: "leagues"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "league_player_taxi_exits_league_id_fkey"
            columns: ["league_id"]
            isOneToOne: false
            referencedRelation: "v_fantasy_points"
            referencedColumns: ["league_id"]
          },
          {
            foreignKeyName: "league_player_taxi_exits_league_id_fkey"
            columns: ["league_id"]
            isOneToOne: false
            referencedRelation: "v_player_avg_fantasy_points"
            referencedColumns: ["league_id"]
          },
          {
            foreignKeyName: "league_player_taxi_exits_player_id_fkey"
            columns: ["player_id"]
            isOneToOne: false
            referencedRelation: "players"
            referencedColumns: ["id"]
          },
        ]
      }
      league_seasons: {
        Row: {
          created_at: string
          id: string
          is_current: boolean
          league_id: string
          matchup_order_version: number
          nba_trade_deadline: string | null
          playoff_bracket_seed_ids: string[] | null
          playoff_round_weeks: number[] | null
          playoff_seed_member_ids: string[] | null
          playoff_start_week: number | null
          regular_season_end: string | null
          regular_season_start: string | null
          rookie_draft_scheduled_at: string | null
          season_year: number
          skipped_weeks: number[]
        }
        Insert: {
          created_at?: string
          id?: string
          is_current?: boolean
          league_id: string
          matchup_order_version?: number
          nba_trade_deadline?: string | null
          playoff_bracket_seed_ids?: string[] | null
          playoff_round_weeks?: number[] | null
          playoff_seed_member_ids?: string[] | null
          playoff_start_week?: number | null
          regular_season_end?: string | null
          regular_season_start?: string | null
          rookie_draft_scheduled_at?: string | null
          season_year: number
          skipped_weeks?: number[]
        }
        Update: {
          created_at?: string
          id?: string
          is_current?: boolean
          league_id?: string
          matchup_order_version?: number
          nba_trade_deadline?: string | null
          playoff_bracket_seed_ids?: string[] | null
          playoff_round_weeks?: number[] | null
          playoff_seed_member_ids?: string[] | null
          playoff_start_week?: number | null
          regular_season_end?: string | null
          regular_season_start?: string | null
          rookie_draft_scheduled_at?: string | null
          season_year?: number
          skipped_weeks?: number[]
        }
        Relationships: [
          {
            foreignKeyName: "league_seasons_league_id_fkey"
            columns: ["league_id"]
            isOneToOne: false
            referencedRelation: "leagues"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "league_seasons_league_id_fkey"
            columns: ["league_id"]
            isOneToOne: false
            referencedRelation: "v_fantasy_points"
            referencedColumns: ["league_id"]
          },
          {
            foreignKeyName: "league_seasons_league_id_fkey"
            columns: ["league_id"]
            isOneToOne: false
            referencedRelation: "v_player_avg_fantasy_points"
            referencedColumns: ["league_id"]
          },
        ]
      }
      league_share_tokens: {
        Row: {
          created_at: string
          league_id: string
          revoked_at: string | null
          token_hash: string
          window_reads: number
          window_started_at: string
        }
        Insert: {
          created_at?: string
          league_id: string
          revoked_at?: string | null
          token_hash: string
          window_reads?: number
          window_started_at?: string
        }
        Update: {
          created_at?: string
          league_id?: string
          revoked_at?: string | null
          token_hash?: string
          window_reads?: number
          window_started_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "league_share_tokens_league_id_fkey"
            columns: ["league_id"]
            isOneToOne: true
            referencedRelation: "leagues"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "league_share_tokens_league_id_fkey"
            columns: ["league_id"]
            isOneToOne: true
            referencedRelation: "v_fantasy_points"
            referencedColumns: ["league_id"]
          },
          {
            foreignKeyName: "league_share_tokens_league_id_fkey"
            columns: ["league_id"]
            isOneToOne: true
            referencedRelation: "v_player_avg_fantasy_points"
            referencedColumns: ["league_id"]
          },
        ]
      }
      league_versions: {
        Row: {
          league_id: string
          reader_ids: string[]
          updated_at: string
          version: number
        }
        Insert: {
          league_id: string
          reader_ids?: string[]
          updated_at?: string
          version?: number
        }
        Update: {
          league_id?: string
          reader_ids?: string[]
          updated_at?: string
          version?: number
        }
        Relationships: [
          {
            foreignKeyName: "league_versions_league_id_fkey"
            columns: ["league_id"]
            isOneToOne: true
            referencedRelation: "leagues"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "league_versions_league_id_fkey"
            columns: ["league_id"]
            isOneToOne: true
            referencedRelation: "v_fantasy_points"
            referencedColumns: ["league_id"]
          },
          {
            foreignKeyName: "league_versions_league_id_fkey"
            columns: ["league_id"]
            isOneToOne: true
            referencedRelation: "v_player_avg_fantasy_points"
            referencedColumns: ["league_id"]
          },
        ]
      }
      leagues: {
        Row: {
          allow_inactive_trades: boolean
          auction_budget: number
          commissioner_id: string
          created_at: string
          deleted_at: string | null
          deleted_by: string | null
          faab_starting_budget: number
          future_pick_years: number
          id: string
          invite_code: string | null
          ir_slots: number
          name: string
          playoff_entrants: number | null
          playoff_round_lengths: number[] | null
          playoff_round_weeks: number[] | null
          playoff_start_week: number
          playoff_total_weeks: number | null
          rookie_draft_order: string
          roster_size: number
          scoring_settings: Json
          slug: string
          status: Database["public"]["Enums"]["league_status"]
          taxi_max_seasons: number | null
          taxi_rule: string
          taxi_slots: number
          team_limit: number
          timezone: string
          trade_deadline: string | null
          trade_veto_mode: string
          trade_veto_threshold_percent: number
          trade_veto_window_hours: number
          updated_at: string
          waiver_mode: string
          weekly_add_limit: number | null
        }
        Insert: {
          allow_inactive_trades?: boolean
          auction_budget?: number
          commissioner_id: string
          created_at?: string
          deleted_at?: string | null
          deleted_by?: string | null
          faab_starting_budget?: number
          future_pick_years?: number
          id?: string
          invite_code?: string | null
          ir_slots?: number
          name: string
          playoff_entrants?: number | null
          playoff_round_lengths?: number[] | null
          playoff_round_weeks?: number[] | null
          playoff_start_week?: number
          playoff_total_weeks?: number | null
          rookie_draft_order?: string
          roster_size?: number
          scoring_settings?: Json
          slug: string
          status?: Database["public"]["Enums"]["league_status"]
          taxi_max_seasons?: number | null
          taxi_rule?: string
          taxi_slots?: number
          team_limit?: number
          timezone?: string
          trade_deadline?: string | null
          trade_veto_mode?: string
          trade_veto_threshold_percent?: number
          trade_veto_window_hours?: number
          updated_at?: string
          waiver_mode?: string
          weekly_add_limit?: number | null
        }
        Update: {
          allow_inactive_trades?: boolean
          auction_budget?: number
          commissioner_id?: string
          created_at?: string
          deleted_at?: string | null
          deleted_by?: string | null
          faab_starting_budget?: number
          future_pick_years?: number
          id?: string
          invite_code?: string | null
          ir_slots?: number
          name?: string
          playoff_entrants?: number | null
          playoff_round_lengths?: number[] | null
          playoff_round_weeks?: number[] | null
          playoff_start_week?: number
          playoff_total_weeks?: number | null
          rookie_draft_order?: string
          roster_size?: number
          scoring_settings?: Json
          slug?: string
          status?: Database["public"]["Enums"]["league_status"]
          taxi_max_seasons?: number | null
          taxi_rule?: string
          taxi_slots?: number
          team_limit?: number
          timezone?: string
          trade_deadline?: string | null
          trade_veto_mode?: string
          trade_veto_threshold_percent?: number
          trade_veto_window_hours?: number
          updated_at?: string
          waiver_mode?: string
          weekly_add_limit?: number | null
        }
        Relationships: [
          {
            foreignKeyName: "leagues_commissioner_id_fkey"
            columns: ["commissioner_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "leagues_deleted_by_fkey"
            columns: ["deleted_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      lineup_optimizer_settings: {
        Row: {
          created_at: string
          enabled: boolean
          enabled_at: string | null
          last_daily_optimized_date: string | null
          last_optimized_at: string | null
          league_id: string
          league_season_id: string
          member_id: string
          updated_at: string
        }
        Insert: {
          created_at?: string
          enabled?: boolean
          enabled_at?: string | null
          last_daily_optimized_date?: string | null
          last_optimized_at?: string | null
          league_id: string
          league_season_id: string
          member_id: string
          updated_at?: string
        }
        Update: {
          created_at?: string
          enabled?: boolean
          enabled_at?: string | null
          last_daily_optimized_date?: string | null
          last_optimized_at?: string | null
          league_id?: string
          league_season_id?: string
          member_id?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "lineup_optimizer_settings_league_id_fkey"
            columns: ["league_id"]
            isOneToOne: false
            referencedRelation: "leagues"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "lineup_optimizer_settings_league_id_fkey"
            columns: ["league_id"]
            isOneToOne: false
            referencedRelation: "v_fantasy_points"
            referencedColumns: ["league_id"]
          },
          {
            foreignKeyName: "lineup_optimizer_settings_league_id_fkey"
            columns: ["league_id"]
            isOneToOne: false
            referencedRelation: "v_player_avg_fantasy_points"
            referencedColumns: ["league_id"]
          },
          {
            foreignKeyName: "lineup_optimizer_settings_league_season_id_fkey"
            columns: ["league_season_id"]
            isOneToOne: false
            referencedRelation: "league_seasons"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "lineup_optimizer_settings_member_id_fkey"
            columns: ["member_id"]
            isOneToOne: false
            referencedRelation: "league_members"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "lineup_optimizer_settings_member_league_fkey"
            columns: ["member_id", "league_id"]
            isOneToOne: false
            referencedRelation: "league_members"
            referencedColumns: ["id", "league_id"]
          },
          {
            foreignKeyName: "lineup_optimizer_settings_season_league_fkey"
            columns: ["league_season_id", "league_id"]
            isOneToOne: false
            referencedRelation: "league_seasons"
            referencedColumns: ["id", "league_id"]
          },
        ]
      }
      lineup_player_pins: {
        Row: {
          game_date: string
          league_id: string
          league_season_id: string
          member_id: string
          pin: string
          player_id: string
        }
        Insert: {
          game_date: string
          league_id: string
          league_season_id: string
          member_id: string
          pin: string
          player_id: string
        }
        Update: {
          game_date?: string
          league_id?: string
          league_season_id?: string
          member_id?: string
          pin?: string
          player_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "lineup_player_pins_league_id_fkey"
            columns: ["league_id"]
            isOneToOne: false
            referencedRelation: "leagues"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "lineup_player_pins_league_id_fkey"
            columns: ["league_id"]
            isOneToOne: false
            referencedRelation: "v_fantasy_points"
            referencedColumns: ["league_id"]
          },
          {
            foreignKeyName: "lineup_player_pins_league_id_fkey"
            columns: ["league_id"]
            isOneToOne: false
            referencedRelation: "v_player_avg_fantasy_points"
            referencedColumns: ["league_id"]
          },
          {
            foreignKeyName: "lineup_player_pins_league_season_id_league_id_fkey"
            columns: ["league_season_id", "league_id"]
            isOneToOne: false
            referencedRelation: "league_seasons"
            referencedColumns: ["id", "league_id"]
          },
          {
            foreignKeyName: "lineup_player_pins_member_id_league_id_fkey"
            columns: ["member_id", "league_id"]
            isOneToOne: false
            referencedRelation: "league_members"
            referencedColumns: ["id", "league_id"]
          },
          {
            foreignKeyName: "lineup_player_pins_player_id_fkey"
            columns: ["player_id"]
            isOneToOne: false
            referencedRelation: "players"
            referencedColumns: ["id"]
          },
        ]
      }
      lineup_slot_templates: {
        Row: {
          id: string
          league_id: string
          slot_count: number
          slot_type: Database["public"]["Enums"]["roster_slot_type"]
        }
        Insert: {
          id?: string
          league_id: string
          slot_count?: number
          slot_type: Database["public"]["Enums"]["roster_slot_type"]
        }
        Update: {
          id?: string
          league_id?: string
          slot_count?: number
          slot_type?: Database["public"]["Enums"]["roster_slot_type"]
        }
        Relationships: [
          {
            foreignKeyName: "lineup_slot_templates_league_id_fkey"
            columns: ["league_id"]
            isOneToOne: false
            referencedRelation: "leagues"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "lineup_slot_templates_league_id_fkey"
            columns: ["league_id"]
            isOneToOne: false
            referencedRelation: "v_fantasy_points"
            referencedColumns: ["league_id"]
          },
          {
            foreignKeyName: "lineup_slot_templates_league_id_fkey"
            columns: ["league_id"]
            isOneToOne: false
            referencedRelation: "v_player_avg_fantasy_points"
            referencedColumns: ["league_id"]
          },
        ]
      }
      lineup_tipoff_dispatches: {
        Row: {
          attempts: number
          error: string | null
          finished_at: string | null
          game_date: string
          input_fingerprint: string | null
          input_revision: number
          lease_until: string | null
          scope: string
          status: string
          tipoff_at: string
          token: string
        }
        Insert: {
          attempts?: number
          error?: string | null
          finished_at?: string | null
          game_date: string
          input_fingerprint?: string | null
          input_revision?: number
          lease_until?: string | null
          scope?: string
          status?: string
          tipoff_at: string
          token?: string
        }
        Update: {
          attempts?: number
          error?: string | null
          finished_at?: string | null
          game_date?: string
          input_fingerprint?: string | null
          input_revision?: number
          lease_until?: string | null
          scope?: string
          status?: string
          tipoff_at?: string
          token?: string
        }
        Relationships: []
      }
      lineup_tipoff_members: {
        Row: {
          completed_at: string
          error: string | null
          input_revision: number
          ir_done: boolean
          league_id: string
          league_season_id: string
          member_id: string
          scope: string
          starter_done: boolean
          tipoff_at: string
        }
        Insert: {
          completed_at?: string
          error?: string | null
          input_revision?: number
          ir_done?: boolean
          league_id: string
          league_season_id: string
          member_id: string
          scope?: string
          starter_done?: boolean
          tipoff_at: string
        }
        Update: {
          completed_at?: string
          error?: string | null
          input_revision?: number
          ir_done?: boolean
          league_id?: string
          league_season_id?: string
          member_id?: string
          scope?: string
          starter_done?: boolean
          tipoff_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "lineup_tipoff_members_dispatch_fkey"
            columns: ["tipoff_at", "scope"]
            isOneToOne: false
            referencedRelation: "lineup_tipoff_dispatches"
            referencedColumns: ["tipoff_at", "scope"]
          },
        ]
      }
      live_poll_leases: {
        Row: {
          acquired_at: string
          expires_at: string
          holder_id: string
          lock_key: number
        }
        Insert: {
          acquired_at?: string
          expires_at: string
          holder_id: string
          lock_key: number
        }
        Update: {
          acquired_at?: string
          expires_at?: string
          holder_id?: string
          lock_key?: number
        }
        Relationships: []
      }
      matchup_forecasts: {
        Row: {
          calculated_at: string
          forecast: Json
          input_revision: number
          league_id: string
          matchup_id: string
          valid_until: string
        }
        Insert: {
          calculated_at?: string
          forecast: Json
          input_revision: number
          league_id: string
          matchup_id: string
          valid_until: string
        }
        Update: {
          calculated_at?: string
          forecast?: Json
          input_revision?: number
          league_id?: string
          matchup_id?: string
          valid_until?: string
        }
        Relationships: [
          {
            foreignKeyName: "matchup_forecasts_league_id_fkey"
            columns: ["league_id"]
            isOneToOne: false
            referencedRelation: "leagues"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "matchup_forecasts_league_id_fkey"
            columns: ["league_id"]
            isOneToOne: false
            referencedRelation: "v_fantasy_points"
            referencedColumns: ["league_id"]
          },
          {
            foreignKeyName: "matchup_forecasts_league_id_fkey"
            columns: ["league_id"]
            isOneToOne: false
            referencedRelation: "v_player_avg_fantasy_points"
            referencedColumns: ["league_id"]
          },
          {
            foreignKeyName: "matchup_forecasts_matchup_id_fkey"
            columns: ["matchup_id"]
            isOneToOne: true
            referencedRelation: "matchups"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "matchup_forecasts_matchup_id_fkey"
            columns: ["matchup_id"]
            isOneToOne: true
            referencedRelation: "v_matchup_detail"
            referencedColumns: ["id"]
          },
        ]
      }
      matchup_totals: {
        Row: {
          away_max_possible_points: number | null
          away_points: number | null
          home_max_possible_points: number | null
          home_points: number | null
          league_id: string
          league_season_id: string
          matchup_id: string
          refreshed_at: string
          version: number
        }
        Insert: {
          away_max_possible_points?: number | null
          away_points?: number | null
          home_max_possible_points?: number | null
          home_points?: number | null
          league_id: string
          league_season_id: string
          matchup_id: string
          refreshed_at?: string
          version: number
        }
        Update: {
          away_max_possible_points?: number | null
          away_points?: number | null
          home_max_possible_points?: number | null
          home_points?: number | null
          league_id?: string
          league_season_id?: string
          matchup_id?: string
          refreshed_at?: string
          version?: number
        }
        Relationships: [
          {
            foreignKeyName: "matchup_totals_league_id_fkey"
            columns: ["league_id"]
            isOneToOne: false
            referencedRelation: "leagues"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "matchup_totals_league_id_fkey"
            columns: ["league_id"]
            isOneToOne: false
            referencedRelation: "v_fantasy_points"
            referencedColumns: ["league_id"]
          },
          {
            foreignKeyName: "matchup_totals_league_id_fkey"
            columns: ["league_id"]
            isOneToOne: false
            referencedRelation: "v_player_avg_fantasy_points"
            referencedColumns: ["league_id"]
          },
          {
            foreignKeyName: "matchup_totals_league_season_id_fkey"
            columns: ["league_season_id"]
            isOneToOne: false
            referencedRelation: "league_seasons"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "matchup_totals_matchup_id_fkey"
            columns: ["matchup_id"]
            isOneToOne: true
            referencedRelation: "matchups"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "matchup_totals_matchup_id_fkey"
            columns: ["matchup_id"]
            isOneToOne: true
            referencedRelation: "v_matchup_detail"
            referencedColumns: ["id"]
          },
        ]
      }
      matchups: {
        Row: {
          away_max_possible_points: number | null
          away_member_id: string
          away_points: number | null
          created_at: string
          end_week_number: number | null
          finalized_at: string | null
          home_max_possible_points: number | null
          home_member_id: string
          home_points: number | null
          id: string
          is_finalized: boolean
          is_voided: boolean
          league_id: string
          league_season_id: string
          matchup_type: Database["public"]["Enums"]["matchup_type"]
          playoff_position: number | null
          playoff_round: number | null
          score_read_started_at: string | null
          week_number: number
          winner_member_id: string | null
        }
        Insert: {
          away_max_possible_points?: number | null
          away_member_id: string
          away_points?: number | null
          created_at?: string
          end_week_number?: number | null
          finalized_at?: string | null
          home_max_possible_points?: number | null
          home_member_id: string
          home_points?: number | null
          id?: string
          is_finalized?: boolean
          is_voided?: boolean
          league_id: string
          league_season_id: string
          matchup_type?: Database["public"]["Enums"]["matchup_type"]
          playoff_position?: number | null
          playoff_round?: number | null
          score_read_started_at?: string | null
          week_number: number
          winner_member_id?: string | null
        }
        Update: {
          away_max_possible_points?: number | null
          away_member_id?: string
          away_points?: number | null
          created_at?: string
          end_week_number?: number | null
          finalized_at?: string | null
          home_max_possible_points?: number | null
          home_member_id?: string
          home_points?: number | null
          id?: string
          is_finalized?: boolean
          is_voided?: boolean
          league_id?: string
          league_season_id?: string
          matchup_type?: Database["public"]["Enums"]["matchup_type"]
          playoff_position?: number | null
          playoff_round?: number | null
          score_read_started_at?: string | null
          week_number?: number
          winner_member_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "matchups_away_member_id_fkey"
            columns: ["away_member_id"]
            isOneToOne: false
            referencedRelation: "league_members"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "matchups_home_member_id_fkey"
            columns: ["home_member_id"]
            isOneToOne: false
            referencedRelation: "league_members"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "matchups_league_id_fkey"
            columns: ["league_id"]
            isOneToOne: false
            referencedRelation: "leagues"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "matchups_league_id_fkey"
            columns: ["league_id"]
            isOneToOne: false
            referencedRelation: "v_fantasy_points"
            referencedColumns: ["league_id"]
          },
          {
            foreignKeyName: "matchups_league_id_fkey"
            columns: ["league_id"]
            isOneToOne: false
            referencedRelation: "v_player_avg_fantasy_points"
            referencedColumns: ["league_id"]
          },
          {
            foreignKeyName: "matchups_league_season_id_fkey"
            columns: ["league_season_id"]
            isOneToOne: false
            referencedRelation: "league_seasons"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "matchups_winner_member_id_fkey"
            columns: ["winner_member_id"]
            isOneToOne: false
            referencedRelation: "league_members"
            referencedColumns: ["id"]
          },
        ]
      }
      nba_draft_class_imports: {
        Row: {
          board_stored_at: string | null
          draft_year: number
          last_attempt_at: string
          last_error: string | null
          official_picks: Json
          source: string | null
        }
        Insert: {
          board_stored_at?: string | null
          draft_year: number
          last_attempt_at: string
          last_error?: string | null
          official_picks?: Json
          source?: string | null
        }
        Update: {
          board_stored_at?: string | null
          draft_year?: number
          last_attempt_at?: string
          last_error?: string | null
          official_picks?: Json
          source?: string | null
        }
        Relationships: []
      }
      nba_games: {
        Row: {
          away_score: number
          away_team: string
          bbref_away_team: string | null
          bbref_home_team: string | null
          created_at: string
          ended_at: string | null
          game_date: string
          game_status_text: string | null
          game_time: string | null
          home_score: number
          home_team: string
          id: string
          live_scoreboard_elapsed_seconds: number | null
          live_stats_elapsed_seconds: number | null
          nba_game_id: string | null
          season_year: number
          sportsdata_game_id: string | null
          started_at: string | null
          stats_synced_at: string | null
          status: string
          updated_at: string
          week_number: number
        }
        Insert: {
          away_score?: number
          away_team: string
          bbref_away_team?: string | null
          bbref_home_team?: string | null
          created_at?: string
          ended_at?: string | null
          game_date: string
          game_status_text?: string | null
          game_time?: string | null
          home_score?: number
          home_team: string
          id?: string
          live_scoreboard_elapsed_seconds?: number | null
          live_stats_elapsed_seconds?: number | null
          nba_game_id?: string | null
          season_year: number
          sportsdata_game_id?: string | null
          started_at?: string | null
          stats_synced_at?: string | null
          status: string
          updated_at?: string
          week_number: number
        }
        Update: {
          away_score?: number
          away_team?: string
          bbref_away_team?: string | null
          bbref_home_team?: string | null
          created_at?: string
          ended_at?: string | null
          game_date?: string
          game_status_text?: string | null
          game_time?: string | null
          home_score?: number
          home_team?: string
          id?: string
          live_scoreboard_elapsed_seconds?: number | null
          live_stats_elapsed_seconds?: number | null
          nba_game_id?: string | null
          season_year?: number
          sportsdata_game_id?: string | null
          started_at?: string | null
          stats_synced_at?: string | null
          status?: string
          updated_at?: string
          week_number?: number
        }
        Relationships: []
      }
      nominations: {
        Row: {
          closed_at: string | null
          countdown_expires_at: string | null
          current_bid_amount: number
          current_bid_to_taxi: boolean
          current_bidder_id: string | null
          draft_id: string
          final_price: number | null
          id: string
          merged_from_player_id: string | null
          nominated_at: string
          nominating_member_id: string
          nomination_order: number
          player_id: string
          status: Database["public"]["Enums"]["nomination_status"]
          winning_member_id: string | null
        }
        Insert: {
          closed_at?: string | null
          countdown_expires_at?: string | null
          current_bid_amount?: number
          current_bid_to_taxi?: boolean
          current_bidder_id?: string | null
          draft_id: string
          final_price?: number | null
          id?: string
          merged_from_player_id?: string | null
          nominated_at?: string
          nominating_member_id: string
          nomination_order: number
          player_id: string
          status?: Database["public"]["Enums"]["nomination_status"]
          winning_member_id?: string | null
        }
        Update: {
          closed_at?: string | null
          countdown_expires_at?: string | null
          current_bid_amount?: number
          current_bid_to_taxi?: boolean
          current_bidder_id?: string | null
          draft_id?: string
          final_price?: number | null
          id?: string
          merged_from_player_id?: string | null
          nominated_at?: string
          nominating_member_id?: string
          nomination_order?: number
          player_id?: string
          status?: Database["public"]["Enums"]["nomination_status"]
          winning_member_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "nominations_current_bidder_id_fkey"
            columns: ["current_bidder_id"]
            isOneToOne: false
            referencedRelation: "league_members"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "nominations_draft_id_fkey"
            columns: ["draft_id"]
            isOneToOne: false
            referencedRelation: "drafts"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "nominations_nominating_member_id_fkey"
            columns: ["nominating_member_id"]
            isOneToOne: false
            referencedRelation: "league_members"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "nominations_player_id_fkey"
            columns: ["player_id"]
            isOneToOne: false
            referencedRelation: "players"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "nominations_winning_member_id_fkey"
            columns: ["winning_member_id"]
            isOneToOne: false
            referencedRelation: "league_members"
            referencedColumns: ["id"]
          },
        ]
      }
      notif_event_catalog: {
        Row: {
          category: string
          default_enabled: boolean
          event_type: string
          label: string
          legacy_column: string
        }
        Insert: {
          category: string
          default_enabled: boolean
          event_type: string
          label: string
          legacy_column: string
        }
        Update: {
          category?: string
          default_enabled?: boolean
          event_type?: string
          label?: string
          legacy_column?: string
        }
        Relationships: []
      }
      notification_outbox: {
        Row: {
          admitted_at: string | null
          attempt_count: number
          available_at: string
          body: string
          category: string
          claim_token: string | null
          claimed_at: string | null
          created_at: string
          data: Json
          dead_lettered_at: string | null
          dedupe_key: string
          delivered_at: string | null
          event_type: string
          expo_ticket_id: string | null
          id: string
          last_error: string | null
          member_id: string
          push_token: string | null
          receipt_attempt_count: number
          suppressed_at: string | null
          suppression_reason: string | null
          ticketed_at: string | null
          title: string
          web_attempt_claim_token: string | null
          web_attempted_at: string | null
          web_delivered_at: string | null
          web_failed_at: string | null
        }
        Insert: {
          admitted_at?: string | null
          attempt_count?: number
          available_at?: string
          body: string
          category: string
          claim_token?: string | null
          claimed_at?: string | null
          created_at?: string
          data?: Json
          dead_lettered_at?: string | null
          dedupe_key: string
          delivered_at?: string | null
          event_type: string
          expo_ticket_id?: string | null
          id?: string
          last_error?: string | null
          member_id: string
          push_token?: string | null
          receipt_attempt_count?: number
          suppressed_at?: string | null
          suppression_reason?: string | null
          ticketed_at?: string | null
          title: string
          web_attempt_claim_token?: string | null
          web_attempted_at?: string | null
          web_delivered_at?: string | null
          web_failed_at?: string | null
        }
        Update: {
          admitted_at?: string | null
          attempt_count?: number
          available_at?: string
          body?: string
          category?: string
          claim_token?: string | null
          claimed_at?: string | null
          created_at?: string
          data?: Json
          dead_lettered_at?: string | null
          dedupe_key?: string
          delivered_at?: string | null
          event_type?: string
          expo_ticket_id?: string | null
          id?: string
          last_error?: string | null
          member_id?: string
          push_token?: string | null
          receipt_attempt_count?: number
          suppressed_at?: string | null
          suppression_reason?: string | null
          ticketed_at?: string | null
          title?: string
          web_attempt_claim_token?: string | null
          web_attempted_at?: string | null
          web_delivered_at?: string | null
          web_failed_at?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "notification_outbox_member_id_fkey"
            columns: ["member_id"]
            isOneToOne: false
            referencedRelation: "league_members"
            referencedColumns: ["id"]
          },
        ]
      }
      notification_preferences: {
        Row: {
          activity_enabled: boolean
          category_settings: Json
          draft_enabled: boolean
          event_settings: Json
          master_enabled: boolean
          trade_enabled: boolean
          updated_at: string
          user_id: string
          waiver_enabled: boolean
        }
        Insert: {
          activity_enabled?: boolean
          category_settings?: Json
          draft_enabled?: boolean
          event_settings?: Json
          master_enabled?: boolean
          trade_enabled?: boolean
          updated_at?: string
          user_id: string
          waiver_enabled?: boolean
        }
        Update: {
          activity_enabled?: boolean
          category_settings?: Json
          draft_enabled?: boolean
          event_settings?: Json
          master_enabled?: boolean
          trade_enabled?: boolean
          updated_at?: string
          user_id?: string
          waiver_enabled?: boolean
        }
        Relationships: [
          {
            foreignKeyName: "notification_preferences_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: true
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      perf_beacons: {
        Row: {
          app_version: string
          bytes_complete: boolean
          cold: boolean
          connection_type: string
          device_class: string
          id: number
          member_id: string
          received_at: string
          request_count: number
          sample_n: number
          screen: string
          transfer_bytes: number
          useful_ms: number
        }
        Insert: {
          app_version: string
          bytes_complete: boolean
          cold: boolean
          connection_type: string
          device_class: string
          id?: never
          member_id: string
          received_at?: string
          request_count: number
          sample_n: number
          screen: string
          transfer_bytes: number
          useful_ms: number
        }
        Update: {
          app_version?: string
          bytes_complete?: boolean
          cold?: boolean
          connection_type?: string
          device_class?: string
          id?: never
          member_id?: string
          received_at?: string
          request_count?: number
          sample_n?: number
          screen?: string
          transfer_bytes?: number
          useful_ms?: number
        }
        Relationships: [
          {
            foreignKeyName: "perf_beacons_member_id_fkey"
            columns: ["member_id"]
            isOneToOne: false
            referencedRelation: "league_members"
            referencedColumns: ["id"]
          },
        ]
      }
      perf_beacons_default: {
        Row: {
          app_version: string
          bytes_complete: boolean
          cold: boolean
          connection_type: string
          device_class: string
          id: number
          member_id: string
          received_at: string
          request_count: number
          sample_n: number
          screen: string
          transfer_bytes: number
          useful_ms: number
        }
        Insert: {
          app_version: string
          bytes_complete: boolean
          cold: boolean
          connection_type: string
          device_class: string
          id?: never
          member_id: string
          received_at?: string
          request_count: number
          sample_n: number
          screen: string
          transfer_bytes: number
          useful_ms: number
        }
        Update: {
          app_version?: string
          bytes_complete?: boolean
          cold?: boolean
          connection_type?: string
          device_class?: string
          id?: never
          member_id?: string
          received_at?: string
          request_count?: number
          sample_n?: number
          screen?: string
          transfer_bytes?: number
          useful_ms?: number
        }
        Relationships: []
      }
      perf_beacons_y2026m11: {
        Row: {
          app_version: string
          bytes_complete: boolean
          cold: boolean
          connection_type: string
          device_class: string
          id: number
          member_id: string
          received_at: string
          request_count: number
          sample_n: number
          screen: string
          transfer_bytes: number
          useful_ms: number
        }
        Insert: {
          app_version: string
          bytes_complete: boolean
          cold: boolean
          connection_type: string
          device_class: string
          id?: never
          member_id: string
          received_at?: string
          request_count: number
          sample_n: number
          screen: string
          transfer_bytes: number
          useful_ms: number
        }
        Update: {
          app_version?: string
          bytes_complete?: boolean
          cold?: boolean
          connection_type?: string
          device_class?: string
          id?: never
          member_id?: string
          received_at?: string
          request_count?: number
          sample_n?: number
          screen?: string
          transfer_bytes?: number
          useful_ms?: number
        }
        Relationships: []
      }
      perf_beacons_y2026m12: {
        Row: {
          app_version: string
          bytes_complete: boolean
          cold: boolean
          connection_type: string
          device_class: string
          id: number
          member_id: string
          received_at: string
          request_count: number
          sample_n: number
          screen: string
          transfer_bytes: number
          useful_ms: number
        }
        Insert: {
          app_version: string
          bytes_complete: boolean
          cold: boolean
          connection_type: string
          device_class: string
          id?: never
          member_id: string
          received_at?: string
          request_count: number
          sample_n: number
          screen: string
          transfer_bytes: number
          useful_ms: number
        }
        Update: {
          app_version?: string
          bytes_complete?: boolean
          cold?: boolean
          connection_type?: string
          device_class?: string
          id?: never
          member_id?: string
          received_at?: string
          request_count?: number
          sample_n?: number
          screen?: string
          transfer_bytes?: number
          useful_ms?: number
        }
        Relationships: []
      }
      perf_beacons_y2027m01: {
        Row: {
          app_version: string
          bytes_complete: boolean
          cold: boolean
          connection_type: string
          device_class: string
          id: number
          member_id: string
          received_at: string
          request_count: number
          sample_n: number
          screen: string
          transfer_bytes: number
          useful_ms: number
        }
        Insert: {
          app_version: string
          bytes_complete: boolean
          cold: boolean
          connection_type: string
          device_class: string
          id?: never
          member_id: string
          received_at?: string
          request_count: number
          sample_n: number
          screen: string
          transfer_bytes: number
          useful_ms: number
        }
        Update: {
          app_version?: string
          bytes_complete?: boolean
          cold?: boolean
          connection_type?: string
          device_class?: string
          id?: never
          member_id?: string
          received_at?: string
          request_count?: number
          sample_n?: number
          screen?: string
          transfer_bytes?: number
          useful_ms?: number
        }
        Relationships: []
      }
      player_game_stats: {
        Row: {
          assists: number | null
          blocks: number | null
          created_at: string
          defensive_rebounds: number | null
          did_not_play: boolean
          double_double: boolean | null
          field_goals_attempted: number | null
          field_goals_made: number | null
          free_throws_attempted: number | null
          free_throws_made: number | null
          game_date: string | null
          game_id: string
          id: string
          is_home: boolean | null
          minutes_played: number | null
          offensive_rebounds: number | null
          personal_fouls: number | null
          player_id: string
          plus_minus: number | null
          points: number | null
          rebounds: number | null
          season_year: number
          steals: number | null
          three_pointers_attempted: number | null
          three_pointers_made: number | null
          triple_double: boolean | null
          turnovers: number | null
          updated_at: string
          week_number: number
        }
        Insert: {
          assists?: number | null
          blocks?: number | null
          created_at?: string
          defensive_rebounds?: number | null
          did_not_play?: boolean
          double_double?: boolean | null
          field_goals_attempted?: number | null
          field_goals_made?: number | null
          free_throws_attempted?: number | null
          free_throws_made?: number | null
          game_date?: string | null
          game_id: string
          id?: string
          is_home?: boolean | null
          minutes_played?: number | null
          offensive_rebounds?: number | null
          personal_fouls?: number | null
          player_id: string
          plus_minus?: number | null
          points?: number | null
          rebounds?: number | null
          season_year: number
          steals?: number | null
          three_pointers_attempted?: number | null
          three_pointers_made?: number | null
          triple_double?: boolean | null
          turnovers?: number | null
          updated_at?: string
          week_number: number
        }
        Update: {
          assists?: number | null
          blocks?: number | null
          created_at?: string
          defensive_rebounds?: number | null
          did_not_play?: boolean
          double_double?: boolean | null
          field_goals_attempted?: number | null
          field_goals_made?: number | null
          free_throws_attempted?: number | null
          free_throws_made?: number | null
          game_date?: string | null
          game_id?: string
          id?: string
          is_home?: boolean | null
          minutes_played?: number | null
          offensive_rebounds?: number | null
          personal_fouls?: number | null
          player_id?: string
          plus_minus?: number | null
          points?: number | null
          rebounds?: number | null
          season_year?: number
          steals?: number | null
          three_pointers_attempted?: number | null
          three_pointers_made?: number | null
          triple_double?: boolean | null
          turnovers?: number | null
          updated_at?: string
          week_number?: number
        }
        Relationships: [
          {
            foreignKeyName: "player_game_stats_game_id_fkey"
            columns: ["game_id"]
            isOneToOne: false
            referencedRelation: "nba_games"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "player_game_stats_player_id_fkey"
            columns: ["player_id"]
            isOneToOne: false
            referencedRelation: "players"
            referencedColumns: ["id"]
          },
        ]
      }
      player_projections: {
        Row: {
          fetched_at: string
          id: string
          player_id: string
          projected_assists: number | null
          projected_blocks: number | null
          projected_double_doubles: number | null
          projected_field_goals_attempted: number | null
          projected_field_goals_made: number | null
          projected_free_throws_attempted: number | null
          projected_free_throws_made: number | null
          projected_minutes: number | null
          projected_points: number | null
          projected_rebounds: number | null
          projected_stat_points: number | null
          projected_steals: number | null
          projected_three_pointers_made: number | null
          projected_triple_doubles: number | null
          projected_turnovers: number | null
          season_year: number
          week_number: number
        }
        Insert: {
          fetched_at?: string
          id?: string
          player_id: string
          projected_assists?: number | null
          projected_blocks?: number | null
          projected_double_doubles?: number | null
          projected_field_goals_attempted?: number | null
          projected_field_goals_made?: number | null
          projected_free_throws_attempted?: number | null
          projected_free_throws_made?: number | null
          projected_minutes?: number | null
          projected_points?: number | null
          projected_rebounds?: number | null
          projected_stat_points?: number | null
          projected_steals?: number | null
          projected_three_pointers_made?: number | null
          projected_triple_doubles?: number | null
          projected_turnovers?: number | null
          season_year: number
          week_number: number
        }
        Update: {
          fetched_at?: string
          id?: string
          player_id?: string
          projected_assists?: number | null
          projected_blocks?: number | null
          projected_double_doubles?: number | null
          projected_field_goals_attempted?: number | null
          projected_field_goals_made?: number | null
          projected_free_throws_attempted?: number | null
          projected_free_throws_made?: number | null
          projected_minutes?: number | null
          projected_points?: number | null
          projected_rebounds?: number | null
          projected_stat_points?: number | null
          projected_steals?: number | null
          projected_three_pointers_made?: number | null
          projected_triple_doubles?: number | null
          projected_turnovers?: number | null
          season_year?: number
          week_number?: number
        }
        Relationships: [
          {
            foreignKeyName: "player_projections_player_id_fkey"
            columns: ["player_id"]
            isOneToOne: false
            referencedRelation: "players"
            referencedColumns: ["id"]
          },
        ]
      }
      player_season_averages: {
        Row: {
          averages: Json | null
          avg_fantasy_points: number | null
          league_id: string
          league_season_id: string
          player_id: string
          refreshed_at: string
          season_year: number
          version: number
        }
        Insert: {
          averages?: Json | null
          avg_fantasy_points?: number | null
          league_id: string
          league_season_id: string
          player_id: string
          refreshed_at?: string
          season_year: number
          version: number
        }
        Update: {
          averages?: Json | null
          avg_fantasy_points?: number | null
          league_id?: string
          league_season_id?: string
          player_id?: string
          refreshed_at?: string
          season_year?: number
          version?: number
        }
        Relationships: [
          {
            foreignKeyName: "player_season_averages_league_id_fkey"
            columns: ["league_id"]
            isOneToOne: false
            referencedRelation: "leagues"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "player_season_averages_league_id_fkey"
            columns: ["league_id"]
            isOneToOne: false
            referencedRelation: "v_fantasy_points"
            referencedColumns: ["league_id"]
          },
          {
            foreignKeyName: "player_season_averages_league_id_fkey"
            columns: ["league_id"]
            isOneToOne: false
            referencedRelation: "v_player_avg_fantasy_points"
            referencedColumns: ["league_id"]
          },
          {
            foreignKeyName: "player_season_averages_league_season_id_fkey"
            columns: ["league_season_id"]
            isOneToOne: false
            referencedRelation: "league_seasons"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "player_season_averages_player_id_fkey"
            columns: ["player_id"]
            isOneToOne: false
            referencedRelation: "players"
            referencedColumns: ["id"]
          },
        ]
      }
      player_watches: {
        Row: {
          created_at: string
          league_id: string
          member_id: string
          player_id: string
        }
        Insert: {
          created_at?: string
          league_id: string
          member_id: string
          player_id: string
        }
        Update: {
          created_at?: string
          league_id?: string
          member_id?: string
          player_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "player_watches_league_id_fkey"
            columns: ["league_id"]
            isOneToOne: false
            referencedRelation: "leagues"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "player_watches_league_id_fkey"
            columns: ["league_id"]
            isOneToOne: false
            referencedRelation: "v_fantasy_points"
            referencedColumns: ["league_id"]
          },
          {
            foreignKeyName: "player_watches_league_id_fkey"
            columns: ["league_id"]
            isOneToOne: false
            referencedRelation: "v_player_avg_fantasy_points"
            referencedColumns: ["league_id"]
          },
          {
            foreignKeyName: "player_watches_member_id_fkey"
            columns: ["member_id"]
            isOneToOne: false
            referencedRelation: "league_members"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "player_watches_player_id_fkey"
            columns: ["player_id"]
            isOneToOne: false
            referencedRelation: "players"
            referencedColumns: ["id"]
          },
        ]
      }
      players: {
        Row: {
          birthdate: string | null
          career_games_base: number | null
          career_games_base_attempted_at: string | null
          career_games_base_checked_at: string | null
          career_games_base_season: number | null
          career_games_base_source: string | null
          career_games_checked_at: string | null
          career_regular_season_games: number | null
          created_at: string
          display_name: string | null
          draft_overall_pick: number | null
          draft_round: number | null
          draft_status: string | null
          draft_year: number | null
          dynasty_rank: number | null
          dynasty_rank_fetched_at: string | null
          dynasty_rank_source: string | null
          eligible_positions: string[]
          espn_id: string | null
          first_name: string
          headshot_url: string | null
          height_inches: number | null
          id: string
          injury_expected_return: string
          injury_reason: string
          injury_status: string | null
          jersey_number: string | null
          last_name: string
          nba_draft_number: number | null
          nba_id: string | null
          nba_team: string | null
          position: Database["public"]["Enums"]["nba_position"] | null
          sleeper_id: string | null
          sportsdata_id: string | null
          status: string | null
          updated_at: string
          weight_lb: number | null
          years_exp: number | null
        }
        Insert: {
          birthdate?: string | null
          career_games_base?: number | null
          career_games_base_attempted_at?: string | null
          career_games_base_checked_at?: string | null
          career_games_base_season?: number | null
          career_games_base_source?: string | null
          career_games_checked_at?: string | null
          career_regular_season_games?: number | null
          created_at?: string
          display_name?: string | null
          draft_overall_pick?: number | null
          draft_round?: number | null
          draft_status?: string | null
          draft_year?: number | null
          dynasty_rank?: number | null
          dynasty_rank_fetched_at?: string | null
          dynasty_rank_source?: string | null
          eligible_positions?: string[]
          espn_id?: string | null
          first_name: string
          headshot_url?: string | null
          height_inches?: number | null
          id?: string
          injury_expected_return?: string
          injury_reason?: string
          injury_status?: string | null
          jersey_number?: string | null
          last_name: string
          nba_draft_number?: number | null
          nba_id?: string | null
          nba_team?: string | null
          position?: Database["public"]["Enums"]["nba_position"] | null
          sleeper_id?: string | null
          sportsdata_id?: string | null
          status?: string | null
          updated_at?: string
          weight_lb?: number | null
          years_exp?: number | null
        }
        Update: {
          birthdate?: string | null
          career_games_base?: number | null
          career_games_base_attempted_at?: string | null
          career_games_base_checked_at?: string | null
          career_games_base_season?: number | null
          career_games_base_source?: string | null
          career_games_checked_at?: string | null
          career_regular_season_games?: number | null
          created_at?: string
          display_name?: string | null
          draft_overall_pick?: number | null
          draft_round?: number | null
          draft_status?: string | null
          draft_year?: number | null
          dynasty_rank?: number | null
          dynasty_rank_fetched_at?: string | null
          dynasty_rank_source?: string | null
          eligible_positions?: string[]
          espn_id?: string | null
          first_name?: string
          headshot_url?: string | null
          height_inches?: number | null
          id?: string
          injury_expected_return?: string
          injury_reason?: string
          injury_status?: string | null
          jersey_number?: string | null
          last_name?: string
          nba_draft_number?: number | null
          nba_id?: string | null
          nba_team?: string | null
          position?: Database["public"]["Enums"]["nba_position"] | null
          sleeper_id?: string | null
          sportsdata_id?: string | null
          status?: string | null
          updated_at?: string
          weight_lb?: number | null
          years_exp?: number | null
        }
        Relationships: []
      }
      profiles: {
        Row: {
          avatar_url: string | null
          created_at: string
          display_name: string | null
          id: string
          push_token: string | null
          push_token_revocation_hash: string | null
          timezone: string
          updated_at: string
          username: string
        }
        Insert: {
          avatar_url?: string | null
          created_at?: string
          display_name?: string | null
          id: string
          push_token?: string | null
          push_token_revocation_hash?: string | null
          timezone?: string
          updated_at?: string
          username: string
        }
        Update: {
          avatar_url?: string | null
          created_at?: string
          display_name?: string | null
          id?: string
          push_token?: string | null
          push_token_revocation_hash?: string | null
          timezone?: string
          updated_at?: string
          username?: string
        }
        Relationships: []
      }
      projection_sync_runs: {
        Row: {
          completed_at: string | null
          created_at: string
          error_message: string | null
          http_status: number | null
          id: string
          matched_count: number
          parser_version: string
          projection_date: string | null
          projection_period_end: string
          projection_type: string
          row_count: number
          season_year: number | null
          source: string
          source_metadata: Json
          source_url: string
          started_at: string
          status: string
          unmatched_count: number
          week_number: number | null
        }
        Insert: {
          completed_at?: string | null
          created_at?: string
          error_message?: string | null
          http_status?: number | null
          id?: string
          matched_count?: number
          parser_version?: string
          projection_date?: string | null
          projection_period_end?: string
          projection_type: string
          row_count?: number
          season_year?: number | null
          source?: string
          source_metadata?: Json
          source_url: string
          started_at?: string
          status?: string
          unmatched_count?: number
          week_number?: number | null
        }
        Update: {
          completed_at?: string | null
          created_at?: string
          error_message?: string | null
          http_status?: number | null
          id?: string
          matched_count?: number
          parser_version?: string
          projection_date?: string | null
          projection_period_end?: string
          projection_type?: string
          row_count?: number
          season_year?: number | null
          source?: string
          source_metadata?: Json
          source_url?: string
          started_at?: string
          status?: string
          unmatched_count?: number
          week_number?: number | null
        }
        Relationships: []
      }
      public_read_log: {
        Row: {
          hour: string
          league_id: string
          reads: number
          rejected: number
          resource: string
        }
        Insert: {
          hour: string
          league_id: string
          reads?: number
          rejected?: number
          resource: string
        }
        Update: {
          hour?: string
          league_id?: string
          reads?: number
          rejected?: number
          resource?: string
        }
        Relationships: [
          {
            foreignKeyName: "public_read_log_league_id_fkey"
            columns: ["league_id"]
            isOneToOne: false
            referencedRelation: "leagues"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "public_read_log_league_id_fkey"
            columns: ["league_id"]
            isOneToOne: false
            referencedRelation: "v_fantasy_points"
            referencedColumns: ["league_id"]
          },
          {
            foreignKeyName: "public_read_log_league_id_fkey"
            columns: ["league_id"]
            isOneToOne: false
            referencedRelation: "v_player_avg_fantasy_points"
            referencedColumns: ["league_id"]
          },
        ]
      }
      roster_players: {
        Row: {
          acquired_at: string
          acquired_via: string
          acquisition_cost: number | null
          id: string
          is_on_ir: boolean
          is_on_taxi: boolean
          league_id: string
          league_season_id: string
          locked_until_slate_end: boolean | null
          member_id: string
          player_id: string
          taxi_start_season_year: number | null
        }
        Insert: {
          acquired_at?: string
          acquired_via: string
          acquisition_cost?: number | null
          id?: string
          is_on_ir?: boolean
          is_on_taxi?: boolean
          league_id: string
          league_season_id: string
          member_id: string
          player_id: string
          taxi_start_season_year?: number | null
        }
        Update: {
          acquired_at?: string
          acquired_via?: string
          acquisition_cost?: number | null
          id?: string
          is_on_ir?: boolean
          is_on_taxi?: boolean
          league_id?: string
          league_season_id?: string
          member_id?: string
          player_id?: string
          taxi_start_season_year?: number | null
        }
        Relationships: [
          {
            foreignKeyName: "roster_players_league_id_fkey"
            columns: ["league_id"]
            isOneToOne: false
            referencedRelation: "leagues"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "roster_players_league_id_fkey"
            columns: ["league_id"]
            isOneToOne: false
            referencedRelation: "v_fantasy_points"
            referencedColumns: ["league_id"]
          },
          {
            foreignKeyName: "roster_players_league_id_fkey"
            columns: ["league_id"]
            isOneToOne: false
            referencedRelation: "v_player_avg_fantasy_points"
            referencedColumns: ["league_id"]
          },
          {
            foreignKeyName: "roster_players_league_season_id_fkey"
            columns: ["league_season_id"]
            isOneToOne: false
            referencedRelation: "league_seasons"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "roster_players_member_id_fkey"
            columns: ["member_id"]
            isOneToOne: false
            referencedRelation: "league_members"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "roster_players_player_id_fkey"
            columns: ["player_id"]
            isOneToOne: false
            referencedRelation: "players"
            referencedColumns: ["id"]
          },
        ]
      }
      roster_transactions: {
        Row: {
          acquired_to_taxi: boolean | null
          id: string
          league_id: string
          league_season_id: string
          member_id: string
          occurred_at: string
          player_id: string
          related_claim_id: string | null
          related_nomination_id: string | null
          related_trade_id: string | null
          transaction_type: string
        }
        Insert: {
          acquired_to_taxi?: boolean | null
          id?: string
          league_id: string
          league_season_id: string
          member_id: string
          occurred_at?: string
          player_id: string
          related_claim_id?: string | null
          related_nomination_id?: string | null
          related_trade_id?: string | null
          transaction_type: string
        }
        Update: {
          acquired_to_taxi?: boolean | null
          id?: string
          league_id?: string
          league_season_id?: string
          member_id?: string
          occurred_at?: string
          player_id?: string
          related_claim_id?: string | null
          related_nomination_id?: string | null
          related_trade_id?: string | null
          transaction_type?: string
        }
        Relationships: [
          {
            foreignKeyName: "roster_transactions_league_id_fkey"
            columns: ["league_id"]
            isOneToOne: false
            referencedRelation: "leagues"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "roster_transactions_league_id_fkey"
            columns: ["league_id"]
            isOneToOne: false
            referencedRelation: "v_fantasy_points"
            referencedColumns: ["league_id"]
          },
          {
            foreignKeyName: "roster_transactions_league_id_fkey"
            columns: ["league_id"]
            isOneToOne: false
            referencedRelation: "v_player_avg_fantasy_points"
            referencedColumns: ["league_id"]
          },
          {
            foreignKeyName: "roster_transactions_league_season_id_fkey"
            columns: ["league_season_id"]
            isOneToOne: false
            referencedRelation: "league_seasons"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "roster_transactions_member_id_fkey"
            columns: ["member_id"]
            isOneToOne: false
            referencedRelation: "league_members"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "roster_transactions_player_id_fkey"
            columns: ["player_id"]
            isOneToOne: false
            referencedRelation: "players"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "roster_transactions_related_claim_id_fkey"
            columns: ["related_claim_id"]
            isOneToOne: false
            referencedRelation: "waiver_claims"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "roster_transactions_related_nomination_id_fkey"
            columns: ["related_nomination_id"]
            isOneToOne: false
            referencedRelation: "nominations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "roster_transactions_related_trade_id_fkey"
            columns: ["related_trade_id"]
            isOneToOne: false
            referencedRelation: "trades"
            referencedColumns: ["id"]
          },
        ]
      }
      scheduler_health_hint: {
        Row: {
          changed_at: string
          id: boolean
          level: string
          reason: string
          revision: number
        }
        Insert: {
          changed_at: string
          id?: boolean
          level: string
          reason: string
          revision: number
        }
        Update: {
          changed_at?: string
          id?: boolean
          level?: string
          reason?: string
          revision?: number
        }
        Relationships: []
      }
      season_weeks: {
        Row: {
          id: string
          season_year: number
          week_end: string
          week_number: number
          week_start: string
        }
        Insert: {
          id?: string
          season_year: number
          week_end: string
          week_number: number
          week_start: string
        }
        Update: {
          id?: string
          season_year?: number
          week_end?: string
          week_number?: number
          week_start?: string
        }
        Relationships: []
      }
      sleeper_projection_rows: {
        Row: {
          assists: number
          blocks: number
          double_doubles: number | null
          fetched_at: string
          field_goals_attempted: number
          field_goals_made: number
          free_throws_attempted: number
          free_throws_made: number
          game_date: string
          id: string
          last_modified: number
          minutes: number
          opponent: string
          player_id: string
          points: number
          rebounds: number
          season_year: number
          sleeper_id: string
          source_game_id: string
          steals: number
          team: string
          three_pointers_attempted: number
          three_pointers_made: number
          triple_doubles: number | null
          turnovers: number
          week_number: number
        }
        Insert: {
          assists: number
          blocks: number
          double_doubles?: number | null
          fetched_at?: string
          field_goals_attempted: number
          field_goals_made: number
          free_throws_attempted: number
          free_throws_made: number
          game_date: string
          id?: string
          last_modified: number
          minutes: number
          opponent: string
          player_id: string
          points: number
          rebounds: number
          season_year: number
          sleeper_id: string
          source_game_id: string
          steals: number
          team: string
          three_pointers_attempted: number
          three_pointers_made: number
          triple_doubles?: number | null
          turnovers: number
          week_number: number
        }
        Update: {
          assists?: number
          blocks?: number
          double_doubles?: number | null
          fetched_at?: string
          field_goals_attempted?: number
          field_goals_made?: number
          free_throws_attempted?: number
          free_throws_made?: number
          game_date?: string
          id?: string
          last_modified?: number
          minutes?: number
          opponent?: string
          player_id?: string
          points?: number
          rebounds?: number
          season_year?: number
          sleeper_id?: string
          source_game_id?: string
          steals?: number
          team?: string
          three_pointers_attempted?: number
          three_pointers_made?: number
          triple_doubles?: number | null
          turnovers?: number
          week_number?: number
        }
        Relationships: [
          {
            foreignKeyName: "sleeper_projection_rows_player_id_fkey"
            columns: ["player_id"]
            isOneToOne: false
            referencedRelation: "players"
            referencedColumns: ["id"]
          },
        ]
      }
      snake_draft_picks: {
        Row: {
          draft_id: string
          draft_pick_id: string | null
          id: string
          member_id: string
          overall_pick: number
          pick_in_round: number
          picked_at: string | null
          player_id: string | null
          round: number
          skip_reason: string | null
          skipped_at: string | null
          timer_expires_at: string | null
          to_taxi: boolean
        }
        Insert: {
          draft_id: string
          draft_pick_id?: string | null
          id?: string
          member_id: string
          overall_pick: number
          pick_in_round: number
          picked_at?: string | null
          player_id?: string | null
          round: number
          skip_reason?: string | null
          skipped_at?: string | null
          timer_expires_at?: string | null
          to_taxi?: boolean
        }
        Update: {
          draft_id?: string
          draft_pick_id?: string | null
          id?: string
          member_id?: string
          overall_pick?: number
          pick_in_round?: number
          picked_at?: string | null
          player_id?: string | null
          round?: number
          skip_reason?: string | null
          skipped_at?: string | null
          timer_expires_at?: string | null
          to_taxi?: boolean
        }
        Relationships: [
          {
            foreignKeyName: "snake_draft_picks_draft_id_fkey"
            columns: ["draft_id"]
            isOneToOne: false
            referencedRelation: "drafts"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "snake_draft_picks_draft_pick_id_fkey"
            columns: ["draft_pick_id"]
            isOneToOne: false
            referencedRelation: "draft_picks"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "snake_draft_picks_member_id_fkey"
            columns: ["member_id"]
            isOneToOne: false
            referencedRelation: "league_members"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "snake_draft_picks_player_id_fkey"
            columns: ["player_id"]
            isOneToOne: false
            referencedRelation: "players"
            referencedColumns: ["id"]
          },
        ]
      }
      standings: {
        Row: {
          created_at: string
          id: string
          league_id: string
          league_season_id: string
          losses: number
          max_possible_points: number
          member_id: string
          points_against: number
          points_for: number
          ties: number
          waiver_priority: number
          week_number: number
          wins: number
        }
        Insert: {
          created_at?: string
          id?: string
          league_id: string
          league_season_id: string
          losses?: number
          max_possible_points?: number
          member_id: string
          points_against?: number
          points_for?: number
          ties?: number
          waiver_priority?: number
          week_number: number
          wins?: number
        }
        Update: {
          created_at?: string
          id?: string
          league_id?: string
          league_season_id?: string
          losses?: number
          max_possible_points?: number
          member_id?: string
          points_against?: number
          points_for?: number
          ties?: number
          waiver_priority?: number
          week_number?: number
          wins?: number
        }
        Relationships: [
          {
            foreignKeyName: "standings_league_id_fkey"
            columns: ["league_id"]
            isOneToOne: false
            referencedRelation: "leagues"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "standings_league_id_fkey"
            columns: ["league_id"]
            isOneToOne: false
            referencedRelation: "v_fantasy_points"
            referencedColumns: ["league_id"]
          },
          {
            foreignKeyName: "standings_league_id_fkey"
            columns: ["league_id"]
            isOneToOne: false
            referencedRelation: "v_player_avg_fantasy_points"
            referencedColumns: ["league_id"]
          },
          {
            foreignKeyName: "standings_league_season_id_fkey"
            columns: ["league_season_id"]
            isOneToOne: false
            referencedRelation: "league_seasons"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "standings_member_id_fkey"
            columns: ["member_id"]
            isOneToOne: false
            referencedRelation: "league_members"
            referencedColumns: ["id"]
          },
        ]
      }
      standings_current: {
        Row: {
          league_id: string
          league_season_id: string
          losses: number
          max_points_for: number
          member_id: string
          points_against: number
          points_for: number
          refreshed_at: string
          team_name: string
          ties: number
          version: number
          wins: number
        }
        Insert: {
          league_id: string
          league_season_id: string
          losses: number
          max_points_for: number
          member_id: string
          points_against: number
          points_for: number
          refreshed_at?: string
          team_name: string
          ties: number
          version: number
          wins: number
        }
        Update: {
          league_id?: string
          league_season_id?: string
          losses?: number
          max_points_for?: number
          member_id?: string
          points_against?: number
          points_for?: number
          refreshed_at?: string
          team_name?: string
          ties?: number
          version?: number
          wins?: number
        }
        Relationships: [
          {
            foreignKeyName: "standings_current_league_id_fkey"
            columns: ["league_id"]
            isOneToOne: false
            referencedRelation: "leagues"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "standings_current_league_id_fkey"
            columns: ["league_id"]
            isOneToOne: false
            referencedRelation: "v_fantasy_points"
            referencedColumns: ["league_id"]
          },
          {
            foreignKeyName: "standings_current_league_id_fkey"
            columns: ["league_id"]
            isOneToOne: false
            referencedRelation: "v_player_avg_fantasy_points"
            referencedColumns: ["league_id"]
          },
          {
            foreignKeyName: "standings_current_league_season_id_fkey"
            columns: ["league_season_id"]
            isOneToOne: false
            referencedRelation: "league_seasons"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "standings_current_member_id_fkey"
            columns: ["member_id"]
            isOneToOne: false
            referencedRelation: "league_members"
            referencedColumns: ["id"]
          },
        ]
      }
      sync_jobs: {
        Row: {
          claim_token: string | null
          claimed_at: string | null
          completed_at: string | null
          completed_items: number
          created_at: string
          error_log: Json | null
          failed_items: number
          id: string
          job_type: string
          metadata: Json | null
          started_at: string | null
          status: string
          total_items: number | null
        }
        Insert: {
          claim_token?: string | null
          claimed_at?: string | null
          completed_at?: string | null
          completed_items?: number
          created_at?: string
          error_log?: Json | null
          failed_items?: number
          id?: string
          job_type: string
          metadata?: Json | null
          started_at?: string | null
          status?: string
          total_items?: number | null
        }
        Update: {
          claim_token?: string | null
          claimed_at?: string | null
          completed_at?: string | null
          completed_items?: number
          created_at?: string
          error_log?: Json | null
          failed_items?: number
          id?: string
          job_type?: string
          metadata?: Json | null
          started_at?: string | null
          status?: string
          total_items?: number | null
        }
        Relationships: []
      }
      sync_runs: {
        Row: {
          details: Json
          error: string | null
          finished_at: string | null
          function_name: string
          id: string
          rows_affected: number | null
          started_at: string
          status: string
        }
        Insert: {
          details?: Json
          error?: string | null
          finished_at?: string | null
          function_name: string
          id?: string
          rows_affected?: number | null
          started_at?: string
          status?: string
        }
        Update: {
          details?: Json
          error?: string | null
          finished_at?: string | null
          function_name?: string
          id?: string
          rows_affected?: number | null
          started_at?: string
          status?: string
        }
        Relationships: []
      }
      trade_block_items: {
        Row: {
          created_at: string
          id: string
          league_id: string
          member_id: string
          note: string | null
          pick_id: string | null
          player_id: string | null
          updated_at: string
        }
        Insert: {
          created_at?: string
          id?: string
          league_id: string
          member_id: string
          note?: string | null
          pick_id?: string | null
          player_id?: string | null
          updated_at?: string
        }
        Update: {
          created_at?: string
          id?: string
          league_id?: string
          member_id?: string
          note?: string | null
          pick_id?: string | null
          player_id?: string | null
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "trade_block_items_league_id_fkey"
            columns: ["league_id"]
            isOneToOne: false
            referencedRelation: "leagues"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "trade_block_items_league_id_fkey"
            columns: ["league_id"]
            isOneToOne: false
            referencedRelation: "v_fantasy_points"
            referencedColumns: ["league_id"]
          },
          {
            foreignKeyName: "trade_block_items_league_id_fkey"
            columns: ["league_id"]
            isOneToOne: false
            referencedRelation: "v_player_avg_fantasy_points"
            referencedColumns: ["league_id"]
          },
          {
            foreignKeyName: "trade_block_items_member_id_fkey"
            columns: ["member_id"]
            isOneToOne: false
            referencedRelation: "league_members"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "trade_block_items_pick_id_fkey"
            columns: ["pick_id"]
            isOneToOne: false
            referencedRelation: "draft_picks"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "trade_block_items_player_id_fkey"
            columns: ["player_id"]
            isOneToOne: false
            referencedRelation: "players"
            referencedColumns: ["id"]
          },
        ]
      }
      trade_estimate_history: {
        Row: {
          formula_version: string
          quote_id: string | null
          recorded_at: string
          snapshot: Json
          trade_id: string
        }
        Insert: {
          formula_version: string
          quote_id?: string | null
          recorded_at?: string
          snapshot: Json
          trade_id: string
        }
        Update: {
          formula_version?: string
          quote_id?: string | null
          recorded_at?: string
          snapshot?: Json
          trade_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "trade_estimate_history_quote_id_fkey"
            columns: ["quote_id"]
            isOneToOne: false
            referencedRelation: "trade_estimate_quotes"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "trade_estimate_history_trade_id_fkey"
            columns: ["trade_id"]
            isOneToOne: false
            referencedRelation: "trades"
            referencedColumns: ["id"]
          },
        ]
      }
      trade_estimate_quotes: {
        Row: {
          analysis: Json
          created_at: string
          expires_at: string
          id: string
          input_version: string
          inputs: Json
          league_id: string
          league_season_id: string
          member_id: string
          model_version: string
          terms: Json
        }
        Insert: {
          analysis: Json
          created_at?: string
          expires_at?: string
          id?: string
          input_version: string
          inputs: Json
          league_id: string
          league_season_id: string
          member_id: string
          model_version: string
          terms: Json
        }
        Update: {
          analysis?: Json
          created_at?: string
          expires_at?: string
          id?: string
          input_version?: string
          inputs?: Json
          league_id?: string
          league_season_id?: string
          member_id?: string
          model_version?: string
          terms?: Json
        }
        Relationships: [
          {
            foreignKeyName: "trade_estimate_quotes_league_id_fkey"
            columns: ["league_id"]
            isOneToOne: false
            referencedRelation: "leagues"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "trade_estimate_quotes_league_id_fkey"
            columns: ["league_id"]
            isOneToOne: false
            referencedRelation: "v_fantasy_points"
            referencedColumns: ["league_id"]
          },
          {
            foreignKeyName: "trade_estimate_quotes_league_id_fkey"
            columns: ["league_id"]
            isOneToOne: false
            referencedRelation: "v_player_avg_fantasy_points"
            referencedColumns: ["league_id"]
          },
          {
            foreignKeyName: "trade_estimate_quotes_league_season_id_fkey"
            columns: ["league_season_id"]
            isOneToOne: false
            referencedRelation: "league_seasons"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "trade_estimate_quotes_member_id_fkey"
            columns: ["member_id"]
            isOneToOne: false
            referencedRelation: "league_members"
            referencedColumns: ["id"]
          },
        ]
      }
      trade_estimates: {
        Row: {
          quote_id: string | null
          recorded_at: string
          trade_id: string
          unavailable_reason: string | null
        }
        Insert: {
          quote_id?: string | null
          recorded_at?: string
          trade_id: string
          unavailable_reason?: string | null
        }
        Update: {
          quote_id?: string | null
          recorded_at?: string
          trade_id?: string
          unavailable_reason?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "trade_estimates_quote_id_fkey"
            columns: ["quote_id"]
            isOneToOne: false
            referencedRelation: "trade_estimate_quotes"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "trade_estimates_trade_id_fkey"
            columns: ["trade_id"]
            isOneToOne: true
            referencedRelation: "trades"
            referencedColumns: ["id"]
          },
        ]
      }
      trade_items: {
        Row: {
          created_at: string
          faab_amount: number
          from_member_id: string
          id: string
          league_id: string
          pick_id: string | null
          player_id: string | null
          side: Database["public"]["Enums"]["trade_side"]
          to_ir: boolean
          to_member_id: string
          to_taxi: boolean
          trade_id: string
        }
        Insert: {
          created_at?: string
          faab_amount?: number
          from_member_id: string
          id?: string
          league_id: string
          pick_id?: string | null
          player_id?: string | null
          side: Database["public"]["Enums"]["trade_side"]
          to_ir?: boolean
          to_member_id: string
          to_taxi?: boolean
          trade_id: string
        }
        Update: {
          created_at?: string
          faab_amount?: number
          from_member_id?: string
          id?: string
          league_id?: string
          pick_id?: string | null
          player_id?: string | null
          side?: Database["public"]["Enums"]["trade_side"]
          to_ir?: boolean
          to_member_id?: string
          to_taxi?: boolean
          trade_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "trade_items_from_member_id_fkey"
            columns: ["from_member_id"]
            isOneToOne: false
            referencedRelation: "league_members"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "trade_items_from_participant_fkey"
            columns: ["trade_id", "from_member_id"]
            isOneToOne: false
            referencedRelation: "trade_participants"
            referencedColumns: ["trade_id", "member_id"]
          },
          {
            foreignKeyName: "trade_items_league_id_fkey"
            columns: ["league_id"]
            isOneToOne: false
            referencedRelation: "leagues"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "trade_items_league_id_fkey"
            columns: ["league_id"]
            isOneToOne: false
            referencedRelation: "v_fantasy_points"
            referencedColumns: ["league_id"]
          },
          {
            foreignKeyName: "trade_items_league_id_fkey"
            columns: ["league_id"]
            isOneToOne: false
            referencedRelation: "v_player_avg_fantasy_points"
            referencedColumns: ["league_id"]
          },
          {
            foreignKeyName: "trade_items_pick_id_fkey"
            columns: ["pick_id"]
            isOneToOne: false
            referencedRelation: "draft_picks"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "trade_items_player_id_fkey"
            columns: ["player_id"]
            isOneToOne: false
            referencedRelation: "players"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "trade_items_to_member_id_fkey"
            columns: ["to_member_id"]
            isOneToOne: false
            referencedRelation: "league_members"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "trade_items_to_participant_fkey"
            columns: ["trade_id", "to_member_id"]
            isOneToOne: false
            referencedRelation: "trade_participants"
            referencedColumns: ["trade_id", "member_id"]
          },
          {
            foreignKeyName: "trade_items_trade_id_fkey"
            columns: ["trade_id"]
            isOneToOne: false
            referencedRelation: "trades"
            referencedColumns: ["id"]
          },
        ]
      }
      trade_participants: {
        Row: {
          accepted_at: string | null
          created_at: string
          drop_player_ids: string[]
          is_initiator: boolean
          league_id: string
          member_id: string
          proposed_at: string
          roster_moves: Json
          sort_order: number
          trade_id: string
        }
        Insert: {
          accepted_at?: string | null
          created_at?: string
          drop_player_ids?: string[]
          is_initiator?: boolean
          league_id: string
          member_id: string
          proposed_at: string
          roster_moves?: Json
          sort_order?: number
          trade_id: string
        }
        Update: {
          accepted_at?: string | null
          created_at?: string
          drop_player_ids?: string[]
          is_initiator?: boolean
          league_id?: string
          member_id?: string
          proposed_at?: string
          roster_moves?: Json
          sort_order?: number
          trade_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "trade_participants_league_id_fkey"
            columns: ["league_id"]
            isOneToOne: false
            referencedRelation: "leagues"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "trade_participants_league_id_fkey"
            columns: ["league_id"]
            isOneToOne: false
            referencedRelation: "v_fantasy_points"
            referencedColumns: ["league_id"]
          },
          {
            foreignKeyName: "trade_participants_league_id_fkey"
            columns: ["league_id"]
            isOneToOne: false
            referencedRelation: "v_player_avg_fantasy_points"
            referencedColumns: ["league_id"]
          },
          {
            foreignKeyName: "trade_participants_member_id_fkey"
            columns: ["member_id"]
            isOneToOne: false
            referencedRelation: "league_members"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "trade_participants_trade_id_fkey"
            columns: ["trade_id"]
            isOneToOne: false
            referencedRelation: "trades"
            referencedColumns: ["id"]
          },
        ]
      }
      trade_value_cache: {
        Row: {
          league_id: string
          league_season_id: string
          refreshed_at: string
          revaluation: Json
          trade_id: string
          valid_until: string
          version: number
        }
        Insert: {
          league_id: string
          league_season_id: string
          refreshed_at?: string
          revaluation: Json
          trade_id: string
          valid_until: string
          version: number
        }
        Update: {
          league_id?: string
          league_season_id?: string
          refreshed_at?: string
          revaluation?: Json
          trade_id?: string
          valid_until?: string
          version?: number
        }
        Relationships: [
          {
            foreignKeyName: "trade_value_cache_league_id_fkey"
            columns: ["league_id"]
            isOneToOne: false
            referencedRelation: "leagues"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "trade_value_cache_league_id_fkey"
            columns: ["league_id"]
            isOneToOne: false
            referencedRelation: "v_fantasy_points"
            referencedColumns: ["league_id"]
          },
          {
            foreignKeyName: "trade_value_cache_league_id_fkey"
            columns: ["league_id"]
            isOneToOne: false
            referencedRelation: "v_player_avg_fantasy_points"
            referencedColumns: ["league_id"]
          },
          {
            foreignKeyName: "trade_value_cache_league_season_id_fkey"
            columns: ["league_season_id"]
            isOneToOne: false
            referencedRelation: "league_seasons"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "trade_value_cache_trade_id_fkey"
            columns: ["trade_id"]
            isOneToOne: true
            referencedRelation: "trades"
            referencedColumns: ["id"]
          },
        ]
      }
      trade_value_reviews: {
        Row: {
          candidate_ids: string[]
          fetched_at: string
          reason: string
          resolved_at: string | null
          resolved_by: string | null
          resolved_player_id: string | null
          source_id: string
          source_name: string
          source_positions: string[]
          source_team: string
          trade_value: number
        }
        Insert: {
          candidate_ids?: string[]
          fetched_at: string
          reason: string
          resolved_at?: string | null
          resolved_by?: string | null
          resolved_player_id?: string | null
          source_id: string
          source_name: string
          source_positions: string[]
          source_team: string
          trade_value: number
        }
        Update: {
          candidate_ids?: string[]
          fetched_at?: string
          reason?: string
          resolved_at?: string | null
          resolved_by?: string | null
          resolved_player_id?: string | null
          source_id?: string
          source_name?: string
          source_positions?: string[]
          source_team?: string
          trade_value?: number
        }
        Relationships: [
          {
            foreignKeyName: "trade_value_reviews_resolved_player_id_fkey"
            columns: ["resolved_player_id"]
            isOneToOne: false
            referencedRelation: "players"
            referencedColumns: ["id"]
          },
        ]
      }
      trade_vetos: {
        Row: {
          id: string
          league_id: string
          member_id: string
          trade_id: string
          veto_type: Database["public"]["Enums"]["veto_type"]
          vetoed_at: string
        }
        Insert: {
          id?: string
          league_id: string
          member_id: string
          trade_id: string
          veto_type: Database["public"]["Enums"]["veto_type"]
          vetoed_at?: string
        }
        Update: {
          id?: string
          league_id?: string
          member_id?: string
          trade_id?: string
          veto_type?: Database["public"]["Enums"]["veto_type"]
          vetoed_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "trade_vetos_league_id_fkey"
            columns: ["league_id"]
            isOneToOne: false
            referencedRelation: "leagues"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "trade_vetos_league_id_fkey"
            columns: ["league_id"]
            isOneToOne: false
            referencedRelation: "v_fantasy_points"
            referencedColumns: ["league_id"]
          },
          {
            foreignKeyName: "trade_vetos_league_id_fkey"
            columns: ["league_id"]
            isOneToOne: false
            referencedRelation: "v_player_avg_fantasy_points"
            referencedColumns: ["league_id"]
          },
          {
            foreignKeyName: "trade_vetos_member_id_fkey"
            columns: ["member_id"]
            isOneToOne: false
            referencedRelation: "league_members"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "trade_vetos_trade_id_fkey"
            columns: ["trade_id"]
            isOneToOne: false
            referencedRelation: "trades"
            referencedColumns: ["id"]
          },
        ]
      }
      trades: {
        Row: {
          accepted_at: string | null
          completed_at: string | null
          completion_failure_reason: string | null
          countered_from_trade_id: string | null
          edited_from_trade_id: string | null
          expires_at: string | null
          id: string
          is_multi_team: boolean
          league_id: string
          league_season_id: string
          legality_issues: Json
          notes: string | null
          parent_trade_id: string | null
          proposed_at: string
          proposer_faab_amount: number
          proposer_member_id: string
          recipient_faab_amount: number
          recipient_member_id: string
          replaced_by_trade_id: string | null
          status: Database["public"]["Enums"]["trade_status"]
          version: number
          veto_window_expires_at: string | null
          vetoed_at: string | null
        }
        Insert: {
          accepted_at?: string | null
          completed_at?: string | null
          completion_failure_reason?: string | null
          countered_from_trade_id?: string | null
          edited_from_trade_id?: string | null
          expires_at?: string | null
          id?: string
          is_multi_team?: boolean
          league_id: string
          league_season_id: string
          legality_issues?: Json
          notes?: string | null
          parent_trade_id?: string | null
          proposed_at?: string
          proposer_faab_amount?: number
          proposer_member_id: string
          recipient_faab_amount?: number
          recipient_member_id: string
          replaced_by_trade_id?: string | null
          status?: Database["public"]["Enums"]["trade_status"]
          version?: number
          veto_window_expires_at?: string | null
          vetoed_at?: string | null
        }
        Update: {
          accepted_at?: string | null
          completed_at?: string | null
          completion_failure_reason?: string | null
          countered_from_trade_id?: string | null
          edited_from_trade_id?: string | null
          expires_at?: string | null
          id?: string
          is_multi_team?: boolean
          league_id?: string
          league_season_id?: string
          legality_issues?: Json
          notes?: string | null
          parent_trade_id?: string | null
          proposed_at?: string
          proposer_faab_amount?: number
          proposer_member_id?: string
          recipient_faab_amount?: number
          recipient_member_id?: string
          replaced_by_trade_id?: string | null
          status?: Database["public"]["Enums"]["trade_status"]
          version?: number
          veto_window_expires_at?: string | null
          vetoed_at?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "trades_countered_from_trade_id_fkey"
            columns: ["countered_from_trade_id"]
            isOneToOne: false
            referencedRelation: "trades"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "trades_edited_from_trade_id_fkey"
            columns: ["edited_from_trade_id"]
            isOneToOne: false
            referencedRelation: "trades"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "trades_league_id_fkey"
            columns: ["league_id"]
            isOneToOne: false
            referencedRelation: "leagues"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "trades_league_id_fkey"
            columns: ["league_id"]
            isOneToOne: false
            referencedRelation: "v_fantasy_points"
            referencedColumns: ["league_id"]
          },
          {
            foreignKeyName: "trades_league_id_fkey"
            columns: ["league_id"]
            isOneToOne: false
            referencedRelation: "v_player_avg_fantasy_points"
            referencedColumns: ["league_id"]
          },
          {
            foreignKeyName: "trades_league_season_id_fkey"
            columns: ["league_season_id"]
            isOneToOne: false
            referencedRelation: "league_seasons"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "trades_parent_trade_id_fkey"
            columns: ["parent_trade_id"]
            isOneToOne: false
            referencedRelation: "trades"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "trades_proposer_member_id_fkey"
            columns: ["proposer_member_id"]
            isOneToOne: false
            referencedRelation: "league_members"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "trades_recipient_member_id_fkey"
            columns: ["recipient_member_id"]
            isOneToOne: false
            referencedRelation: "league_members"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "trades_replaced_by_trade_id_fkey"
            columns: ["replaced_by_trade_id"]
            isOneToOne: false
            referencedRelation: "trades"
            referencedColumns: ["id"]
          },
        ]
      }
      waiver_claims: {
        Row: {
          bid_amount: number
          claim_order: number
          drop_player_id: string | null
          drop_roster_slot: string | null
          failure_reason: string | null
          id: string
          league_id: string
          league_season_id: string
          member_id: string
          player_id: string
          priority_at_submission: number
          process_date: string
          processed_at: string | null
          status: Database["public"]["Enums"]["waiver_claim_status"]
          submitted_at: string
          to_ir: boolean
          to_taxi: boolean
        }
        Insert: {
          bid_amount?: number
          claim_order?: number
          drop_player_id?: string | null
          drop_roster_slot?: string | null
          failure_reason?: string | null
          id?: string
          league_id: string
          league_season_id: string
          member_id: string
          player_id: string
          priority_at_submission: number
          process_date: string
          processed_at?: string | null
          status?: Database["public"]["Enums"]["waiver_claim_status"]
          submitted_at?: string
          to_ir?: boolean
          to_taxi?: boolean
        }
        Update: {
          bid_amount?: number
          claim_order?: number
          drop_player_id?: string | null
          drop_roster_slot?: string | null
          failure_reason?: string | null
          id?: string
          league_id?: string
          league_season_id?: string
          member_id?: string
          player_id?: string
          priority_at_submission?: number
          process_date?: string
          processed_at?: string | null
          status?: Database["public"]["Enums"]["waiver_claim_status"]
          submitted_at?: string
          to_ir?: boolean
          to_taxi?: boolean
        }
        Relationships: [
          {
            foreignKeyName: "waiver_claims_drop_player_id_fkey"
            columns: ["drop_player_id"]
            isOneToOne: false
            referencedRelation: "players"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "waiver_claims_league_id_fkey"
            columns: ["league_id"]
            isOneToOne: false
            referencedRelation: "leagues"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "waiver_claims_league_id_fkey"
            columns: ["league_id"]
            isOneToOne: false
            referencedRelation: "v_fantasy_points"
            referencedColumns: ["league_id"]
          },
          {
            foreignKeyName: "waiver_claims_league_id_fkey"
            columns: ["league_id"]
            isOneToOne: false
            referencedRelation: "v_player_avg_fantasy_points"
            referencedColumns: ["league_id"]
          },
          {
            foreignKeyName: "waiver_claims_league_season_id_fkey"
            columns: ["league_season_id"]
            isOneToOne: false
            referencedRelation: "league_seasons"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "waiver_claims_member_id_fkey"
            columns: ["member_id"]
            isOneToOne: false
            referencedRelation: "league_members"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "waiver_claims_player_id_fkey"
            columns: ["player_id"]
            isOneToOne: false
            referencedRelation: "players"
            referencedColumns: ["id"]
          },
        ]
      }
      waiver_priorities: {
        Row: {
          id: string
          league_id: string
          league_season_id: string
          member_id: string
          priority: number
        }
        Insert: {
          id?: string
          league_id: string
          league_season_id: string
          member_id: string
          priority: number
        }
        Update: {
          id?: string
          league_id?: string
          league_season_id?: string
          member_id?: string
          priority?: number
        }
        Relationships: [
          {
            foreignKeyName: "waiver_priorities_league_id_fkey"
            columns: ["league_id"]
            isOneToOne: false
            referencedRelation: "leagues"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "waiver_priorities_league_id_fkey"
            columns: ["league_id"]
            isOneToOne: false
            referencedRelation: "v_fantasy_points"
            referencedColumns: ["league_id"]
          },
          {
            foreignKeyName: "waiver_priorities_league_id_fkey"
            columns: ["league_id"]
            isOneToOne: false
            referencedRelation: "v_player_avg_fantasy_points"
            referencedColumns: ["league_id"]
          },
          {
            foreignKeyName: "waiver_priorities_league_season_id_fkey"
            columns: ["league_season_id"]
            isOneToOne: false
            referencedRelation: "league_seasons"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "waiver_priorities_member_id_fkey"
            columns: ["member_id"]
            isOneToOne: false
            referencedRelation: "league_members"
            referencedColumns: ["id"]
          },
        ]
      }
      waiver_wire_log: {
        Row: {
          claimed_by_claim_id: string | null
          cleared_at: string | null
          clears_at: string
          dropped_by_member_id: string | null
          id: string
          league_id: string
          league_season_id: string
          placed_on_waivers_at: string
          player_id: string
        }
        Insert: {
          claimed_by_claim_id?: string | null
          cleared_at?: string | null
          clears_at: string
          dropped_by_member_id?: string | null
          id?: string
          league_id: string
          league_season_id: string
          placed_on_waivers_at?: string
          player_id: string
        }
        Update: {
          claimed_by_claim_id?: string | null
          cleared_at?: string | null
          clears_at?: string
          dropped_by_member_id?: string | null
          id?: string
          league_id?: string
          league_season_id?: string
          placed_on_waivers_at?: string
          player_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "waiver_wire_log_claimed_by_claim_id_fkey"
            columns: ["claimed_by_claim_id"]
            isOneToOne: false
            referencedRelation: "waiver_claims"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "waiver_wire_log_dropped_by_member_id_fkey"
            columns: ["dropped_by_member_id"]
            isOneToOne: false
            referencedRelation: "league_members"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "waiver_wire_log_league_id_fkey"
            columns: ["league_id"]
            isOneToOne: false
            referencedRelation: "leagues"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "waiver_wire_log_league_id_fkey"
            columns: ["league_id"]
            isOneToOne: false
            referencedRelation: "v_fantasy_points"
            referencedColumns: ["league_id"]
          },
          {
            foreignKeyName: "waiver_wire_log_league_id_fkey"
            columns: ["league_id"]
            isOneToOne: false
            referencedRelation: "v_player_avg_fantasy_points"
            referencedColumns: ["league_id"]
          },
          {
            foreignKeyName: "waiver_wire_log_league_season_id_fkey"
            columns: ["league_season_id"]
            isOneToOne: false
            referencedRelation: "league_seasons"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "waiver_wire_log_player_id_fkey"
            columns: ["player_id"]
            isOneToOne: false
            referencedRelation: "players"
            referencedColumns: ["id"]
          },
        ]
      }
      web_push_subscriptions: {
        Row: {
          auth: string
          created_at: string
          endpoint: string
          id: string
          p256dh: string
          updated_at: string
          user_id: string
        }
        Insert: {
          auth: string
          created_at?: string
          endpoint: string
          id?: string
          p256dh: string
          updated_at?: string
          user_id: string
        }
        Update: {
          auth?: string
          created_at?: string
          endpoint?: string
          id?: string
          p256dh?: string
          updated_at?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "web_push_subscriptions_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      weekly_add_counts: {
        Row: {
          add_count: number
          id: string
          league_id: string
          league_season_id: string
          member_id: string
          updated_at: string
          week_number: number
        }
        Insert: {
          add_count?: number
          id?: string
          league_id: string
          league_season_id: string
          member_id: string
          updated_at?: string
          week_number: number
        }
        Update: {
          add_count?: number
          id?: string
          league_id?: string
          league_season_id?: string
          member_id?: string
          updated_at?: string
          week_number?: number
        }
        Relationships: [
          {
            foreignKeyName: "weekly_add_counts_league_id_fkey"
            columns: ["league_id"]
            isOneToOne: false
            referencedRelation: "leagues"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "weekly_add_counts_league_id_fkey"
            columns: ["league_id"]
            isOneToOne: false
            referencedRelation: "v_fantasy_points"
            referencedColumns: ["league_id"]
          },
          {
            foreignKeyName: "weekly_add_counts_league_id_fkey"
            columns: ["league_id"]
            isOneToOne: false
            referencedRelation: "v_player_avg_fantasy_points"
            referencedColumns: ["league_id"]
          },
          {
            foreignKeyName: "weekly_add_counts_league_season_id_fkey"
            columns: ["league_season_id"]
            isOneToOne: false
            referencedRelation: "league_seasons"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "weekly_add_counts_member_id_fkey"
            columns: ["member_id"]
            isOneToOne: false
            referencedRelation: "league_members"
            referencedColumns: ["id"]
          },
        ]
      }
      weekly_lineups: {
        Row: {
          game_date: string
          id: string
          is_auto_set: boolean
          league_id: string
          league_season_id: string
          member_id: string
          player_id: string
          set_at: string
          slot_type: Database["public"]["Enums"]["roster_slot_type"]
          week_number: number
        }
        Insert: {
          game_date: string
          id?: string
          is_auto_set?: boolean
          league_id: string
          league_season_id: string
          member_id: string
          player_id: string
          set_at?: string
          slot_type: Database["public"]["Enums"]["roster_slot_type"]
          week_number: number
        }
        Update: {
          game_date?: string
          id?: string
          is_auto_set?: boolean
          league_id?: string
          league_season_id?: string
          member_id?: string
          player_id?: string
          set_at?: string
          slot_type?: Database["public"]["Enums"]["roster_slot_type"]
          week_number?: number
        }
        Relationships: [
          {
            foreignKeyName: "weekly_lineups_league_id_fkey"
            columns: ["league_id"]
            isOneToOne: false
            referencedRelation: "leagues"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "weekly_lineups_league_id_fkey"
            columns: ["league_id"]
            isOneToOne: false
            referencedRelation: "v_fantasy_points"
            referencedColumns: ["league_id"]
          },
          {
            foreignKeyName: "weekly_lineups_league_id_fkey"
            columns: ["league_id"]
            isOneToOne: false
            referencedRelation: "v_player_avg_fantasy_points"
            referencedColumns: ["league_id"]
          },
          {
            foreignKeyName: "weekly_lineups_league_season_id_fkey"
            columns: ["league_season_id"]
            isOneToOne: false
            referencedRelation: "league_seasons"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "weekly_lineups_member_id_fkey"
            columns: ["member_id"]
            isOneToOne: false
            referencedRelation: "league_members"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "weekly_lineups_player_id_fkey"
            columns: ["player_id"]
            isOneToOne: false
            referencedRelation: "players"
            referencedColumns: ["id"]
          },
        ]
      }
    }
    Views: {
      mv_player_season_averages: {
        Row: {
          avg_assists: number | null
          avg_blocks: number | null
          avg_field_goals_attempted: number | null
          avg_field_goals_made: number | null
          avg_free_throws_attempted: number | null
          avg_free_throws_made: number | null
          avg_minutes_played: number | null
          avg_points: number | null
          avg_rebounds: number | null
          avg_steals: number | null
          avg_three_pointers_made: number | null
          avg_turnovers: number | null
          double_doubles: number | null
          games_played: number | null
          player_id: string | null
          season_year: number | null
          triple_doubles: number | null
        }
        Insert: {
          avg_assists?: never
          avg_blocks?: never
          avg_field_goals_attempted?: never
          avg_field_goals_made?: never
          avg_free_throws_attempted?: never
          avg_free_throws_made?: never
          avg_minutes_played?: never
          avg_points?: never
          avg_rebounds?: never
          avg_steals?: never
          avg_three_pointers_made?: never
          avg_turnovers?: never
          double_doubles?: number | null
          games_played?: number | null
          player_id?: string | null
          season_year?: number | null
          triple_doubles?: number | null
        }
        Update: {
          avg_assists?: never
          avg_blocks?: never
          avg_field_goals_attempted?: never
          avg_field_goals_made?: never
          avg_free_throws_attempted?: never
          avg_free_throws_made?: never
          avg_minutes_played?: never
          avg_points?: never
          avg_rebounds?: never
          avg_steals?: never
          avg_three_pointers_made?: never
          avg_turnovers?: never
          double_doubles?: number | null
          games_played?: number | null
          player_id?: string | null
          season_year?: number | null
          triple_doubles?: number | null
        }
        Relationships: [
          {
            foreignKeyName: "player_season_totals_player_id_fkey"
            columns: ["player_id"]
            isOneToOne: false
            referencedRelation: "players"
            referencedColumns: ["id"]
          },
        ]
      }
      v_fantasy_points: {
        Row: {
          fantasy_points: number | null
          game_id: string | null
          league_id: string | null
          player_id: string | null
          season_year: number | null
          stat_id: string | null
          week_number: number | null
        }
        Relationships: [
          {
            foreignKeyName: "player_game_stats_game_id_fkey"
            columns: ["game_id"]
            isOneToOne: false
            referencedRelation: "nba_games"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "player_game_stats_player_id_fkey"
            columns: ["player_id"]
            isOneToOne: false
            referencedRelation: "players"
            referencedColumns: ["id"]
          },
        ]
      }
      v_matchup_detail: {
        Row: {
          away_max_possible_points: number | null
          away_member_id: string | null
          away_points: number | null
          away_team_name: string | null
          created_at: string | null
          finalized_at: string | null
          home_max_possible_points: number | null
          home_member_id: string | null
          home_points: number | null
          home_team_name: string | null
          id: string | null
          is_finalized: boolean | null
          league_id: string | null
          league_season_id: string | null
          matchup_type: Database["public"]["Enums"]["matchup_type"] | null
          week_number: number | null
          winner_member_id: string | null
        }
        Relationships: [
          {
            foreignKeyName: "matchups_away_member_id_fkey"
            columns: ["away_member_id"]
            isOneToOne: false
            referencedRelation: "league_members"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "matchups_home_member_id_fkey"
            columns: ["home_member_id"]
            isOneToOne: false
            referencedRelation: "league_members"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "matchups_league_id_fkey"
            columns: ["league_id"]
            isOneToOne: false
            referencedRelation: "leagues"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "matchups_league_id_fkey"
            columns: ["league_id"]
            isOneToOne: false
            referencedRelation: "v_fantasy_points"
            referencedColumns: ["league_id"]
          },
          {
            foreignKeyName: "matchups_league_id_fkey"
            columns: ["league_id"]
            isOneToOne: false
            referencedRelation: "v_player_avg_fantasy_points"
            referencedColumns: ["league_id"]
          },
          {
            foreignKeyName: "matchups_league_season_id_fkey"
            columns: ["league_season_id"]
            isOneToOne: false
            referencedRelation: "league_seasons"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "matchups_winner_member_id_fkey"
            columns: ["winner_member_id"]
            isOneToOne: false
            referencedRelation: "league_members"
            referencedColumns: ["id"]
          },
        ]
      }
      v_player_avg_fantasy_points: {
        Row: {
          avg_fantasy_points: number | null
          league_id: string | null
          player_id: string | null
          season_year: number | null
        }
        Relationships: [
          {
            foreignKeyName: "player_season_totals_player_id_fkey"
            columns: ["player_id"]
            isOneToOne: false
            referencedRelation: "players"
            referencedColumns: ["id"]
          },
        ]
      }
    }
    Functions: {
      accept_trade_atomic: {
        Args: { p_accepting_member_id: string; p_trade_id: string }
        Returns: Json
      }
      accept_trade_with_plan_atomic: {
        Args: {
          p_drop_player_ids: string[]
          p_ir_player_ids: string[]
          p_member_id: string
          p_roster_moves?: Json
          p_taxi_player_ids: string[]
          p_trade_id: string
          p_user_id: string
        }
        Returns: Json
      }
      activate_rookie_draft_league_atomic: {
        Args: { p_draft_id: string }
        Returns: boolean
      }
      activate_rookie_draft_league_for_user_atomic: {
        Args: { p_draft_id: string; p_user_id: string }
        Returns: boolean
      }
      activate_roster_player_with_lineup_atomic: {
        Args: {
          p_activate_roster_player_id: string
          p_activate_source: string
          p_free_action: string | null
          p_free_roster_player_id: string | null
          p_game_date: string
          p_league_id: string
          p_league_season_id: string
          p_member_id: string
          p_slot_type?: Database["public"]["Enums"]["roster_slot_type"] | null
          p_week_number: number
        }
        Returns: undefined
      }
      activate_roster_player_with_overflow_atomic: {
        Args: {
          p_activate_roster_player_id: string
          p_activate_source: string
          p_free_action: string
          p_free_roster_player_id: string
        }
        Returns: undefined
      }
      add_free_agent_atomic: {
        Args: {
          p_league_id: string
          p_member_id: string
          p_player_id: string
          p_to_ir?: boolean
          p_to_taxi?: boolean
        }
        Returns: undefined
      }
      add_trade_block_item_atomic: {
        Args: {
          p_league_id: string
          p_member_id: string
          p_note?: string
          p_pick_id?: string
          p_player_id?: string
          p_user_id?: string
        }
        Returns: string
      }
      advance_playoff_bracket_atomic: {
        Args: { p_league_id: string }
        Returns: Json
      }
      advance_season_atomic: {
        Args: { p_league_id: string }
        Returns: {
          new_season_id: string
          new_year: number
        }[]
      }
      apply_daily_lineup: {
        Args: {
          p_assignments: Json
          p_game_date: string
          p_league_id: string
          p_league_season_id: string
          p_member_id: string
        }
        Returns: boolean
      }
      apply_player_listed_details: {
        Args: { p_records: Json; p_source: string }
        Returns: Json
      }
      apply_pre_tipoff_lineup: {
        Args: {
          p_assignments: Json
          p_league_id: string
          p_league_season_id: string
          p_member_id: string
          p_scope?: string
          p_tipoff_at: string
          p_token: string
        }
        Returns: boolean
      }
      apply_season_boundary_after_grace: {
        Args: {
          p_action: string
          p_league_id: string
          p_league_season_id: string
          p_reference_at?: string
        }
        Returns: Json
      }
      assert_current_league_season_for_lineup: {
        Args: { p_league_id: string; p_league_season_id: string }
        Returns: undefined
      }
      assert_nba_game_imports: { Args: { p_games: Json }; Returns: undefined }
      assert_nba_game_unambiguous: {
        Args: { p_game_id: string }
        Returns: undefined
      }
      assign_player_nba_id_atomic: {
        Args: { p_nba_id: string; p_player_id: string }
        Returns: string
      }
      auto_manage_ir_service: {
        Args: {
          p_league_id: string
          p_league_season_id: string
          p_member_id: string
        }
        Returns: Json
      }
      auto_manage_ir_tipoff_service: {
        Args: {
          p_league_id: string
          p_league_season_id: string
          p_member_id: string
          p_scope?: string
          p_tipoff_at: string
          p_token: string
        }
        Returns: Json
      }
      auto_pick_snake_pick_atomic: {
        Args: {
          p_draft_id: string
          p_member_id: string
          p_reason?: string
          p_to_taxi?: boolean
        }
        Returns: Json
      }
      auto_set_lineup_atomic: {
        Args: {
          p_assignments: Json
          p_game_date: string
          p_league_id: string
          p_league_season_id: string
          p_member_id: string
        }
        Returns: undefined
      }
      auto_set_lineup_atomic_unchecked: {
        Args: {
          p_assignments: Json
          p_game_date: string
          p_league_id: string
          p_league_season_id: string
          p_member_id: string
        }
        Returns: undefined
      }
      auto_set_lineup_service_atomic: {
        Args: {
          p_assignments: Json
          p_game_date: string
          p_league_id: string
          p_league_season_id: string
          p_member_id: string
        }
        Returns: undefined
      }
      cancel_waiver_claim_atomic: {
        Args: { p_claim_id: string; p_member_id: string; p_user_id?: string }
        Returns: undefined
      }
      capture_score_inputs: {
        Args: { p_league_season_id: string; p_week_number: number }
        Returns: Json
      }
      checkpoint_stats_sync_job_atomic: {
        Args: {
          p_claim_token: string
          p_completed_items: number
          p_job_id: string
          p_metadata: Json
        }
        Returns: boolean
      }
      claim_lineup_refills: {
        Args: { p_limit?: number }
        Returns: {
          league_id: string
          league_season_id: string
          member_id: string
          requested_at: string
        }[]
      }
      claim_lineup_tipoff_dispatch: {
        Args: { p_scope?: string; p_tipoff_at: string; p_token: string }
        Returns: string
      }
      claim_matchup_forecasts: {
        Args: { p_limit?: number }
        Returns: {
          claim_token: string
          matchup_id: string
          revision: number
        }[]
      }
      claim_notification_outbox_atomic: {
        Args: { p_lease_seconds?: number; p_limit?: number }
        Returns: {
          body: string
          category: string
          claim_token: string
          data: Json
          id: string
          member_id: string
          title: string
        }[]
      }
      claim_notification_receipts_atomic: {
        Args: { p_lease_seconds?: number; p_limit?: number }
        Returns: {
          claim_token: string
          expo_ticket_id: string
          id: string
          member_id: string
          push_token: string
        }[]
      }
      claim_player_career_base_atomic: {
        Args: { p_now?: string; p_player_id: string }
        Returns: boolean
      }
      claim_stats_sync_job_atomic: {
        Args: { p_job_id?: string; p_stale_after_seconds?: number }
        Returns: {
          claim_token: string
          completed_items: number
          id: string
          job_type: string
          metadata: Json
          total_items: number
        }[]
      }
      claim_trade_value_sync: {
        Args: { p_request_id: string }
        Returns: boolean
      }
      cleanup_trade_estimate_quotes: { Args: never; Returns: number }
      clear_push_token_for_user_atomic: {
        Args: { p_token: string; p_user_id: string }
        Returns: boolean
      }
      clear_web_push_for_user_atomic: {
        Args: {
          p_endpoint: string
          p_next_credential_hash: string
          p_user_id: string
        }
        Returns: {
          applied: boolean
          generation: number
        }[]
      }
      close_auction_nomination_atomic: {
        Args: { p_nomination_id: string }
        Returns: boolean
      }
      close_expired_auction_nominations_atomic: {
        Args: { p_limit?: number }
        Returns: {
          closed: boolean
          error_code: string
          error_message: string
          nomination_id: string
        }[]
      }
      commissioner_adjust_faab_balance_atomic: {
        Args: { p_balance: number; p_league_id: string; p_member_id: string }
        Returns: number
      }
      commissioner_override_weekly_add_count_atomic: {
        Args: { p_add_count: number; p_league_id: string; p_member_id: string }
        Returns: number
      }
      commissioner_snake_pick_atomic: {
        Args: {
          p_actor_user_id?: string
          p_draft_id: string
          p_member_id: string
          p_player_id: string
          p_to_taxi?: boolean
        }
        Returns: Json
      }
      complete_accepted_trade_atomic: {
        Args: { p_trade_id: string }
        Returns: undefined
      }
      complete_lineup_refill: {
        Args: { p_member_id: string; p_requested_at: string }
        Returns: undefined
      }
      complete_matchup_forecast: {
        Args: {
          p_claim_token: string
          p_forecast: Json
          p_matchup_id: string
          p_revision: number
          p_valid_until: string
        }
        Returns: boolean
      }
      complete_matchup_forecasts: { Args: { p_results: Json }; Returns: Json }
      complete_notification_outbox_atomic: {
        Args: { p_claim_token: string; p_id: string }
        Returns: boolean
      }
      complete_pick_prediction_refresh: {
        Args: { p_source_version: string }
        Returns: boolean
      }
      complete_player_career_base_atomic: {
        Args: {
          p_base?: number
          p_base_season?: number
          p_espn_id: string
          p_nba_id: string
          p_player_id: string
          p_season_year?: number
        }
        Returns: boolean
      }
      complete_player_roster_cycle_atomic: {
        Args: {
          p_espn_records: Json
          p_nba_records: Json
          p_started_at?: string
        }
        Returns: Json
      }
      complete_sleeper_projection_sync: {
        Args: {
          p_http_status: number
          p_metadata?: Json
          p_row_count: number
          p_rows: Json
          p_run_id: string
          p_unmatched_count: number
        }
        Returns: number
      }
      complete_stats_sync_job_atomic: {
        Args: {
          p_claim_token: string
          p_completed_items: number
          p_job_id: string
          p_metadata: Json
        }
        Returns: boolean
      }
      compute_fantasy_points: {
        Args: { p_league_id: string; p_stat_id: string }
        Returns: number
      }
      count_due_waiver_claims: {
        Args: { p_process_date: string }
        Returns: number
      }
      count_final_games_missing_stats: {
        Args: { season_year_param: number }
        Returns: number
      }
      create_auction_nomination_atomic: {
        Args: {
          p_countdown_seconds?: number
          p_draft_id: string
          p_member_id: string
          p_player_id: string
          p_user_id: string
        }
        Returns: {
          closed_at: string | null
          countdown_expires_at: string | null
          current_bid_amount: number
          current_bid_to_taxi: boolean
          current_bidder_id: string | null
          draft_id: string
          final_price: number | null
          id: string
          merged_from_player_id: string | null
          nominated_at: string
          nominating_member_id: string
          nomination_order: number
          player_id: string
          status: Database["public"]["Enums"]["nomination_status"]
          winning_member_id: string | null
        }
        SetofOptions: {
          from: "*"
          to: "nominations"
          isOneToOne: true
          isSetofReturn: false
        }
      }
      create_league: {
        Args: { p_auction_budget?: number; p_name: string; p_team_name: string }
        Returns: Json
      }
      create_mock_draft_room_atomic: {
        Args: {
          p_budget_per_team?: number
          p_draft_type?: string
          p_league_id: string
          p_member_id: string
          p_nomination_order_mode?: string
          p_pick_timer_seconds?: number
          p_room_name?: string
          p_rounds?: number
          p_scheduled_at?: string
          p_timer_expiry_behavior?: string
          p_user_id: string
        }
        Returns: {
          budget_per_team: number | null
          completed_at: string | null
          created_at: string
          created_by_member_id: string | null
          current_nomination_order: number
          draft_type: Database["public"]["Enums"]["draft_type"]
          id: string
          is_mock: boolean
          league_id: string
          league_season_id: string
          nomination_order_mode: string
          order_seed: string
          pause_reason: string | null
          paused_at: string | null
          pick_timer_seconds: number
          rookie_draft_order: string
          room_name: string | null
          rounds: number | null
          scheduled_at: string | null
          started_at: string | null
          status: Database["public"]["Enums"]["draft_status"]
          timer_expiry_behavior: string
          timer_paused_remaining_seconds: number | null
        }
        SetofOptions: {
          from: "*"
          to: "drafts"
          isOneToOne: true
          isSetofReturn: false
        }
      }
      create_or_resume_stats_sync_job_atomic: {
        Args: { p_end_date: string; p_start_date: string }
        Returns: string
      }
      create_waiver_claim_atomic: {
        Args: {
          p_bid_amount?: number
          p_claim_order?: number
          p_drop_player_id?: string
          p_league_id: string
          p_member_id: string
          p_player_id: string
          p_to_ir?: boolean
          p_to_taxi?: boolean
          p_user_id?: string
        }
        Returns: string
      }
      current_season_year_et: { Args: { p_now?: string }; Returns: number }
      dead_letter_notification_outbox_atomic: {
        Args: { p_claim_token: string; p_error: string; p_id: string }
        Returns: boolean
      }
      defer_notification_receipt_state_atomic: {
        Args: {
          p_claim_token: string
          p_error: string
          p_id: string
          p_increment_attempt?: boolean
          p_retry_delay_seconds?: number
        }
        Returns: string
      }
      delete_league_atomic: { Args: { p_league_id: string }; Returns: Json }
      delete_mock_draft_room_atomic: {
        Args: { p_draft_id: string; p_member_id: string; p_user_id: string }
        Returns: undefined
      }
      dispatch_work: { Args: never; Returns: number }
      draft_timer_start_warning: {
        Args: {
          p_league_id: string
          p_pick_timer_seconds?: number
          p_rounds?: number
        }
        Returns: Json
      }
      drop_and_add_free_agent_atomic: {
        Args: {
          p_league_id: string
          p_member_id: string
          p_player_id: string
          p_roster_player_id: string
        }
        Returns: undefined
      }
      drop_player_atomic:
        | { Args: { p_roster_player_id: string }; Returns: undefined }
        | {
            Args: {
              p_expected_league_season_id: string
              p_roster_player_id: string
            }
            Returns: undefined
          }
        | {
            Args: {
              p_expected_league_season_id: string
              p_rookie_draft_id: string
              p_roster_player_id: string
            }
            Returns: undefined
          }
      edit_waiver_claim_atomic: {
        Args: {
          p_bid_amount?: number
          p_claim_id: string
          p_claim_order?: number
          p_drop_player_id?: string
          p_member_id: string
          p_to_ir?: boolean
          p_to_taxi?: boolean
          p_user_id: string
        }
        Returns: undefined
      }
      enqueue_rookie_pick_notification: {
        Args: {
          p_draft_id: string
          p_member_id: string
          p_pick_id: string
          p_player_id: string
        }
        Returns: undefined
      }
      expire_mock_draft_rooms: { Args: never; Returns: number }
      expire_pending_trades_atomic: {
        Args: { p_limit?: number }
        Returns: {
          participant_member_ids: string[]
          proposer_member_id: string
          recipient_member_id: string
          trade_id: string
        }[]
      }
      expire_trade_completion_failure_atomic: {
        Args: { p_reason?: string; p_trade_id: string }
        Returns: undefined
      }
      expire_waiver_wire_logs: { Args: never; Returns: number }
      fail_matchup_forecast: {
        Args: { p_claim_token: string; p_error: string; p_matchup_id: string }
        Returns: boolean
      }
      fail_notification_outbox_atomic: {
        Args: { p_claim_token: string; p_error: string; p_id: string }
        Returns: boolean
      }
      fail_stats_sync_job_atomic: {
        Args: {
          p_claim_token: string
          p_completed_items: number
          p_error: string
          p_job_id: string
          p_metadata: Json
        }
        Returns: boolean
      }
      fail_trade_value_sync: {
        Args: {
          p_request_id: string
          p_retry?: number
          p_retry_date?: string
          p_schedule_retry?: boolean
        }
        Returns: number
      }
      finalize_score_week_atomic: {
        Args: {
          p_finalized_at?: string
          p_league_id: string
          p_league_season_id: string
          p_matchups: Json
          p_reconciliation_at?: string
          p_standings: Json
          p_week_number: number
        }
        Returns: Json
      }
      finish_edge_invocation: {
        Args: {
          p_error?: string
          p_invocation_key: string
          p_rows_affected?: number
          p_status: string
        }
        Returns: undefined
      }
      finish_lineup_tipoff_dispatch: {
        Args: {
          p_error?: string
          p_scope?: string
          p_tipoff_at: string
          p_token: string
        }
        Returns: undefined
      }
      generate_invite_code: { Args: never; Returns: string }
      generate_linear_draft_order: {
        Args: { p_draft_id: string }
        Returns: number
      }
      generate_playoff_bracket_atomic: {
        Args: { p_league_id: string }
        Returns: Json
      }
      get_auto_ir_notices: {
        Args: { p_league_id: string; p_league_season_id: string }
        Returns: Json
      }
      get_backfill_season_plan: {
        Args: { p_now?: string }
        Returns: {
          season_year: number
          source: string
        }[]
      }
      get_compact_matchup_forecast_context: {
        Args: { p_matchup_id: string }
        Returns: Json
      }
      get_dynasty_forecast_inputs: {
        Args: {
          p_league_id: string
          p_limit?: number
          p_member_id: string
          p_offset?: number
          p_player_ids?: string[]
          p_query?: string
          p_season_year?: number
        }
        Returns: {
          age: number
          avg_assists: number
          avg_blocks: number
          avg_fantasy_points: number
          avg_field_goals_attempted: number
          avg_field_goals_made: number
          avg_free_throws_attempted: number
          avg_free_throws_made: number
          avg_points: number
          avg_rebounds: number
          avg_steals: number
          avg_three_pointers_made: number
          avg_turnovers: number
          display_name: string
          dynasty_ranking_id: string
          eligible_positions: string[]
          five_year_rank: number
          games_played: number
          headshot_url: string
          injury_status: string
          nba_id: string
          nba_team: string
          player_id: string
          position: string
          projection_fantasy_points: number
          projection_fetched_at: string
          projection_source: string
          rank_change: number
          ranking_fetched_at: string
          ranking_source: string
          rookie_rank: number
          three_year_rank: number
          trade_value: number
          years_exp: number
        }[]
      }
      get_dynasty_pick_values: {
        Args: { p_league_id: string }
        Returns: {
          draft_year: number
          fetched_at: string
          round: number
          source: string
          tier: string
          trade_value: number
        }[]
      }
      get_league_activity_feed: {
        Args: { p_league_id: string; p_limit?: number; p_offset?: number }
        Returns: {
          body: string
          career_regular_season_games: number
          eligible_positions: string[]
          id: string
          is_system: boolean
          member_id: string
          nba_id: string
          occurred_at: string
          participant_team_names: string[]
          player_id: string
          player_mentions: Json
          player_name: string
          player_position: string
          target_member_id: string
          target_team_name: string
          team_name: string
          title: string
          trade_picks: Json
          transaction_type: string
          years_exp: number
        }[]
      }
      get_league_projection_rows: {
        Args: {
          p_game_date?: string
          p_league_id: string
          p_limit?: number
          p_offset?: number
          p_player_ids?: string[]
          p_season_year?: number
          p_view?: string
        }
        Returns: {
          display_name: string
          eligible_positions: string[]
          headshot_url: string
          injury_status: string
          nba_id: string
          nba_team: string
          next_game_date: string
          next_game_opponent: string
          next_game_time: string
          player_id: string
          position: string
          projection_assists: number
          projection_blocks: number
          projection_date: string
          projection_fantasy_points: number
          projection_fetched_at: string
          projection_field_goal_pct: number
          projection_free_throw_pct: number
          projection_games_played: number
          projection_is_fresh: boolean
          projection_minutes: number
          projection_points: number
          projection_rebounds: number
          projection_source: string
          projection_source_label: string
          projection_status: string
          projection_steals: number
          projection_three_pointers_made: number
          projection_turnovers: number
          projection_view: string
          projection_week_number: number
        }[]
      }
      get_league_settings: { Args: { p_league_id: string }; Returns: Json }
      get_league_version: {
        Args: { p_league_id: string; p_since?: string; p_user_id: string }
        Returns: Json
      }
      get_live_checkpoint_inputs: {
        Args: { p_game_ids: string[]; p_now?: string }
        Returns: {
          away_score: number
          away_team: string
          game_date: string
          game_status_text: string
          game_time: string
          home_score: number
          home_team: string
          id: string
          nba_game_id: string
          needs_scoreboard: boolean
          needs_stats: boolean
          season_year: number
          started_at: string
          stats_synced_at: string
          status: string
          week_number: number
        }[]
      }
      get_live_checkpoint_work: {
        Args: { p_include_scheduled?: boolean; p_now?: string }
        Returns: {
          away_score: number
          away_team: string
          checked_at: string | null
          checkpoint_at: string | null
          game_date: string
          game_time: string | null
          home_score: number
          home_team: string
          id: string
          nba_game_id: string
          needs_final_check: boolean
          status: string
        }[]
      }
      get_live_poll_work: {
        Args: { p_now?: string }
        Returns: {
          away_score: number
          away_team: string
          game_date: string
          game_status_text: string
          game_time: string
          home_score: number
          home_team: string
          id: string
          nba_game_id: string
          needs_scoreboard: boolean
          needs_stats: boolean
          season_year: number
          started_at: string
          stats_synced_at: string
          status: string
          week_number: number
        }[]
      }
      get_matchup_forecast: { Args: { p_matchup_id: string }; Returns: Json }
      get_matchup_forecast_context: {
        Args: { p_matchup_id: string }
        Returns: Json
      }
      get_member_transaction_state: {
        Args: { p_league_id: string; p_member_id: string }
        Returns: {
          add_limit_message: string
          add_limit_resets_at: string
          add_limit_resets_label: string
          faab_balance: number
          faab_starting_budget: number
          league_season_id: string
          waiver_mode: string
          week_number: number
          weekly_add_count: number
          weekly_add_limit: number
        }[]
      }
      get_pending_auto_ir_members: {
        Args: {
          p_excluded_members?: string[]
          p_game_date: string
          p_include_enabled?: boolean
          p_limit?: number
          p_scope?: string
          p_tipoff_at?: string
          p_token?: string
        }
        Returns: {
          league_id: string
          league_season_id: string
          member_id: string
        }[]
      }
      get_pending_tipoff_members: {
        Args: {
          p_excluded_members?: string[]
          p_limit?: number
          p_scope?: string
          p_tipoff_at: string
          p_token: string
        }
        Returns: {
          auto_ir: boolean
          league_id: string
          league_season_id: string
          member_id: string
        }[]
      }
      get_pending_trade_count: {
        Args: { p_league_id: string; p_member_id: string }
        Returns: number
      }
      get_pick_prediction_inputs: {
        Args: { p_league_id: string }
        Returns: Json
      }
      get_pick_prediction_leagues: { Args: never; Returns: string[] }
      get_pre_tipoff_lineup_context: {
        Args: {
          p_league_id: string
          p_league_season_id: string
          p_member_id: string
        }
        Returns: Json
      }
      get_prepared_matchup_forecast_context: {
        Args: { p_matchup_id: string }
        Returns: Json
      }
      get_scheduler_health: { Args: never; Returns: Json }
      get_score_sync_games: {
        Args: {
          p_end_date: string
          p_season_year?: number
          p_start_date: string
        }
        Returns: {
          game_date: string
          id: string
          nba_game_id: string
          season_year: number
          stats_synced_at: string
          status: string
          week_number: number
        }[]
      }
      get_stale_score_weeks: {
        Args: { p_league_season_id: string; p_through_week: number }
        Returns: {
          week_number: number
        }[]
      }
      get_trade_cards: {
        Args: {
          p_league_id: string
          p_member_id: string
          p_trade_ids: string[]
        }
        Returns: Json
      }
      get_trade_estimate_inputs: {
        Args: { p_items: Json; p_member_id: string; p_user_id: string }
        Returns: Json
      }
      get_trade_estimate_reanalysis_batch: {
        Args: { p_run?: string }
        Returns: string[]
      }
      get_trade_estimate_reanalysis_inputs: {
        Args: { p_run?: string; p_trade_id: string }
        Returns: Json
      }
      get_trade_page_refs: {
        Args: {
          p_cursor?: string
          p_league_id: string
          p_limit?: number
          p_member_id: string
        }
        Returns: {
          cursor_token: string
          trade_id: string
        }[]
      }
      get_trade_revaluation_inputs: {
        Args: { p_member_id: string; p_trade_id: string; p_user_id: string }
        Returns: Json
      }
      get_trade_roster_preview: {
        Args: { p_trade_id: string; p_user_id: string }
        Returns: Json
      }
      get_trade_value_sync_state: { Args: never; Returns: Json }
      get_visible_player_totals: {
        Args: {
          p_league_id: string
          p_player_ids: string[]
          p_season_year?: number
        }
        Returns: {
          game_status: string
          game_time: string
          player_id: string
          rounded_fantasy_average: number
          started_at: string
          totals: Json
        }[]
      }
      hold_trade_for_legality_atomic: {
        Args: { p_reason?: string; p_trade_id: string }
        Returns: undefined
      }
      invoke_edge_function: {
        Args: { body?: Json; function_name: string }
        Returns: undefined
      }
      is_regular_season_game_id: {
        Args: { p_game_id: string }
        Returns: boolean
      }
      join_league_by_invite_code: {
        Args: { p_invite_code: string; p_team_name: string }
        Returns: Json
      }
      join_mock_draft_room_atomic: {
        Args: { p_draft_id: string; p_member_id: string; p_user_id: string }
        Returns: undefined
      }
      leave_mock_draft_room_atomic: {
        Args: { p_draft_id: string; p_member_id: string; p_user_id: string }
        Returns: undefined
      }
      lineup_slot_allowed_positions: {
        Args: { p_slot_type: Database["public"]["Enums"]["roster_slot_type"] }
        Returns: string[]
      }
      link_player_sources_atomic: {
        Args: { p_current_roster?: boolean; p_records: Json; p_source: string }
        Returns: Json
      }
      locked_until_slate_end: {
        Args: {
          p_roster: Database["public"]["Tables"]["roster_players"]["Row"]
        }
        Returns: boolean
      }
      make_rookie_selection_atomic: {
        Args: {
          p_destination: string
          p_draft_id: string
          p_drop_roster_player_ids?: string[]
          p_expected_overall_pick?: number
          p_member_id: string
          p_player_id: string
        }
        Returns: Json
      }
      make_snake_pick_atomic: {
        Args: {
          p_draft_id: string
          p_member_id: string
          p_player_id: string
          p_to_taxi?: boolean
        }
        Returns: Json
      }
      mark_tipoff_ir_member_done: {
        Args: {
          p_league_id: string
          p_league_season_id: string
          p_member_id: string
          p_scope?: string
          p_tipoff_at: string
          p_token: string
        }
        Returns: boolean
      }
      merge_duplicate_players: { Args: never; Returns: undefined }
      merge_players: {
        Args: { loser_id: string; winner_id: string }
        Returns: undefined
      }
      notif_admit_delivery_atomic: {
        Args: { p_claim_token: string; p_id: string }
        Returns: boolean
      }
      notif_begin_web_atomic: {
        Args: { p_claim_token: string; p_id: string }
        Returns: string
      }
      notif_finish_web_atomic: {
        Args: { p_claim_token: string; p_id: string; p_sent: boolean }
        Returns: boolean
      }
      notif_list_announcements: {
        Args: { p_league_id: string }
        Returns: {
          author_member_id: string | null
          body: string
          id: string
          league_id: string
          published_at: string
        }[]
        SetofOptions: {
          from: "*"
          to: "league_announcements"
          isOneToOne: false
          isSetofReturn: true
        }
      }
      notif_publish_announcement_atomic: {
        Args: { p_body: string; p_league_id: string; p_request_id: string }
        Returns: string
      }
      notif_scan_due_atomic: { Args: { p_now?: string }; Returns: undefined }
      notif_set_player_watch_atomic: {
        Args: { p_enabled: boolean; p_league_id: string; p_player_id: string }
        Returns: boolean
      }
      notif_suppress_atomic: {
        Args: { p_claim_token: string; p_id: string }
        Returns: boolean
      }
      pause_draft_atomic: {
        Args: { p_actor_user_id?: string; p_draft_id: string }
        Returns: undefined
      }
      pause_draft_for_absence_atomic: {
        Args: { p_actor_user_id?: string; p_draft_id: string }
        Returns: undefined
      }
      perf_summary: {
        Args: { p_days?: number }
        Returns: {
          day: string
          p50_ms: number
          p95_ms: number
          samples: number
          screen: string
        }[]
      }
      place_auction_bid_atomic: {
        Args: {
          p_amount: number
          p_draft_id: string
          p_member_id: string
          p_nomination_id: string
          p_to_taxi?: boolean
          p_user_id: string
        }
        Returns: undefined
      }
      player_window_averages: {
        Args: { p_days: number; p_league_id: string; p_player_ids?: string[] }
        Returns: {
          avg_assists: number
          avg_blocks: number
          avg_fantasy_points: number
          avg_minutes_played: number
          avg_points: number
          avg_rebounds: number
          avg_steals: number
          avg_three_pointers_made: number
          avg_turnovers: number
          games_played: number
          player_id: string
          season_year: number
        }[]
      }
      prepare_matchup_forecast_inputs: {
        Args: { p_game_date?: string; p_matchup_id: string }
        Returns: Json
      }
      preview_trade_legality: {
        Args: {
          p_items: Json
          p_league_id: string
          p_member_ids: string[]
          p_plans?: Json
          p_trade_id?: string
          p_user_id: string
        }
        Returns: Json
      }
      process_due_accepted_trades_atomic: {
        Args: { p_limit?: number }
        Returns: {
          error_code: string
          error_message: string
          participant_member_ids: string[]
          proposer_member_id: string
          recipient_member_id: string
          status: string
          trade_id: string
        }[]
      }
      process_due_waiver_claims_atomic: {
        Args: { p_limit?: number; p_process_date: string }
        Returns: {
          claim_id: string
          failure_reason: string
          member_id: string
          player_id: string
          processed: boolean
          status: Database["public"]["Enums"]["waiver_claim_status"]
        }[]
      }
      process_expired_snake_pick_atomic: {
        Args: { p_draft_id: string }
        Returns: {
          draft_id: string
          error_code: string
          error_message: string
          member_id: string
          pick_id: string
          picked: boolean
          player_id: string
        }[]
      }
      process_expired_snake_picks_atomic: {
        Args: { p_limit?: number }
        Returns: {
          draft_id: string
          error_code: string
          error_message: string
          member_id: string
          pick_id: string
          picked: boolean
          player_id: string
        }[]
      }
      process_next_waiver_claim_atomic: {
        Args: { p_process_date: string }
        Returns: {
          claim_id: string
          failure_reason: string
          member_id: string
          player_id: string
          processed: boolean
          status: Database["public"]["Enums"]["waiver_claim_status"]
        }[]
      }
      process_roster_floor_service: {
        Args: { p_league_id?: string; p_league_season_id?: string }
        Returns: Json
      }
      projection_stat_fantasy_points: {
        Args: {
          p_assists: number
          p_blocks: number
          p_double_doubles: number
          p_field_goals_attempted: number
          p_field_goals_made: number
          p_free_throws_attempted: number
          p_free_throws_made: number
          p_points: number
          p_rebounds: number
          p_scoring_settings: Json
          p_steals: number
          p_three_pointers_made: number
          p_triple_doubles: number
          p_turnovers: number
        }
        Returns: number
      }
      propose_multi_team_trade_atomic: {
        Args: {
          p_expires_at?: string
          p_items: Json
          p_league_id: string
          p_league_season_id: string
          p_notes?: string
          p_participant_member_ids: string[]
          p_proposer_member_id: string
        }
        Returns: string
      }
      propose_trade_atomic: {
        Args: {
          p_expires_at?: string
          p_league_id: string
          p_league_season_id: string
          p_notes?: string
          p_offer_faab_amount?: number
          p_offer_pick_ids: string[]
          p_offer_player_ids: string[]
          p_proposer_member_id: string
          p_recipient_member_id: string
          p_request_faab_amount?: number
          p_request_pick_ids: string[]
          p_request_player_ids: string[]
        }
        Returns: string
      }
      prune_unbounded_history: { Args: never; Returns: Json }
      public_admit_read: { Args: { p_client_key: string }; Returns: Json }
      public_prune_read_log: { Args: never; Returns: number }
      public_read: {
        Args: { p_params?: Json; p_resource: string; p_token: string }
        Returns: Json
      }
      public_read_v2: {
        Args: {
          p_client_key?: string
          p_league_id: string
          p_params?: Json
          p_resource: string
        }
        Returns: Json
      }
      public_share_token: {
        Args: { p_action?: string; p_league_id: string }
        Returns: Json
      }
      publish_nba_schedule_atomic: {
        Args: { p_games: Json; p_season_year: number; p_weeks: Json }
        Returns: number
      }
      publish_trade_values: {
        Args: {
          p_fetched_at: string
          p_mode: string
          p_picks: Json
          p_request_id?: string
          p_rows: Json
          p_source_body: string
        }
        Returns: Json
      }
      queue_daily_stat_corrections: {
        Args: { p_now?: string }
        Returns: string
      }
      queue_trade_estimate_reanalysis: {
        Args: { p_run?: string }
        Returns: number
      }
      rebuild_nba_calendar_atomic: {
        Args: { p_season_year: number }
        Returns: number
      }
      record_live_checkpoint: {
        Args: { p_game_ids: string[]; p_holder: string }
        Returns: undefined
      }
      record_live_poll_attempts: {
        Args: {
          p_checked_ids?: string[]
          p_holder: string
          p_stats_ids?: string[]
        }
        Returns: undefined
      }
      record_nba_draft_class_import: {
        Args: {
          p_draft_year: number
          p_error?: string
          p_picks: Json
          p_source: string
        }
        Returns: Json
      }
      record_notification_outbox_ticket_atomic: {
        Args: {
          p_claim_token: string
          p_expo_ticket_id: string
          p_id: string
          p_push_token: string
          p_receipt_delay_seconds?: number
        }
        Returns: boolean
      }
      record_pre_tipoff_lineup_failure: {
        Args: {
          p_error: string
          p_league_id: string
          p_league_season_id: string
          p_member_id: string
          p_scope?: string
          p_tipoff_at: string
          p_token: string
        }
        Returns: undefined
      }
      refresh_player_search_caches: { Args: never; Returns: undefined }
      register_push_token_atomic: {
        Args: { p_revocation_hash: string; p_token: string; p_user_id: string }
        Returns: undefined
      }
      register_web_push_atomic: {
        Args: {
          p_auth: string
          p_credential_hash: string
          p_endpoint: string
          p_expected_generation: number
          p_next_credential_hash: string
          p_p256dh: string
          p_user_id: string
        }
        Returns: {
          applied: boolean
          generation: number
        }[]
      }
      reject_trade_atomic: {
        Args: { p_member_id: string; p_trade_id: string; p_user_id: string }
        Returns: Json
      }
      release_live_poll_lease: {
        Args: { p_holder_id: string; p_lock_key: number }
        Returns: boolean
      }
      release_stats_sync_job_atomic: {
        Args: {
          p_claim_token: string
          p_completed_items: number
          p_job_id: string
          p_metadata: Json
        }
        Returns: boolean
      }
      remove_trade_block_item_atomic: {
        Args: { p_item_id: string; p_member_id: string; p_user_id?: string }
        Returns: undefined
      }
      renew_lineup_tipoff_dispatch: {
        Args: { p_scope?: string; p_tipoff_at: string; p_token: string }
        Returns: boolean
      }
      renew_live_poll_lease: {
        Args: {
          p_holder_id: string
          p_lock_key: number
          p_ttl_seconds?: number
        }
        Returns: boolean
      }
      renew_work_lease: { Args: { p_invocation_key: string }; Returns: boolean }
      reorder_waiver_claim_atomic: {
        Args: {
          p_claim_id: string
          p_direction: string
          p_member_id: string
          p_user_id: string
        }
        Returns: number
      }
      replace_dynasty_rankings: {
        Args: {
          p_fetched_at: string
          p_min_rows?: number
          p_rows: Json
          p_scoring_format?: string
          p_source: string
          p_source_metadata?: Json
          p_source_url?: string
        }
        Returns: Json
      }
      replace_regular_season_matchups_atomic: {
        Args: {
          p_force?: boolean
          p_league_id: string
          p_league_season_id: string
          p_matchups?: Json
        }
        Returns: Json
      }
      reseed_rookie_draft_picks_atomic: {
        Args: { p_draft_id: string; p_rounds?: number }
        Returns: number
      }
      reset_draft_atomic: {
        Args: { p_actor_user_id?: string; p_draft_id: string }
        Returns: undefined
      }
      resolve_player_imports_atomic: {
        Args: { p_records: Json; p_source: string }
        Returns: Json
      }
      resolve_trade_value_review: {
        Args: { p_player_id: string; p_source_id: string }
        Returns: undefined
      }
      resume_draft_atomic: {
        Args: { p_actor_user_id?: string; p_draft_id: string }
        Returns: undefined
      }
      resume_draft_if_absent_atomic: {
        Args: { p_actor_user_id?: string; p_draft_id: string }
        Returns: undefined
      }
      retention_dashboard: { Args: never; Returns: Json }
      retract_trade_acceptance_atomic: {
        Args: {
          p_expected_version?: number
          p_member_id: string
          p_trade_id: string
          p_user_id: string
        }
        Returns: Json
      }
      revoke_push_token_atomic: {
        Args: { p_revocation_hash: string; p_token: string }
        Returns: boolean
      }
      revoke_web_push_endpoint_atomic: {
        Args: {
          p_credential_hash: string
          p_endpoint: string
          p_expected_generation: number
          p_next_credential_hash: string
        }
        Returns: {
          applied: boolean
          generation: number
        }[]
      }
      run_scheduler_chunk: {
        Args: { p_kind: string; p_now?: string; p_requeue?: boolean }
        Returns: Json
      }
      run_work_maintenance: {
        Args: { p_invocation_key: string }
        Returns: number
      }
      save_client_settings_atomic: {
        Args: { p_kind: string; p_settings: Json }
        Returns: undefined
      }
      save_final_game_snapshot_atomic: {
        Args: {
          p_away_score: number
          p_game_id: string
          p_home_score: number
          p_provider_game_id: string
          p_source_updated_at: string
          p_stats: Json
          p_status_text: string
        }
        Returns: number
      }
      save_game_stats_atomic: {
        Args: {
          p_game_id: string
          p_is_final: boolean
          p_provider_game_id: string
          p_stats: Json
        }
        Returns: number
      }
      save_live_feed_snapshot_atomic: {
        Args: {
          p_game_id: string
          p_provider_game_id: string
          p_snapshot: Json
        }
        Returns: number
      }
      save_live_game_stats_atomic: {
        Args: {
          p_elapsed_seconds: number
          p_game_id: string
          p_provider_game_id: string
          p_stats: Json
        }
        Returns: number
      }
      save_live_scoreboard_atomic: {
        Args: {
          p_away_score: number
          p_elapsed_seconds: number
          p_game_id: string
          p_home_score: number
          p_provider_game_id: string
          p_status: string
          p_status_text: string
        }
        Returns: boolean
      }
      save_pick_predictions: {
        Args: { p_league_id: string; p_rows: Json; p_source_version: string }
        Returns: number
      }
      save_trade_estimate_quote: {
        Args: {
          p_analysis: Json
          p_inputs: Json
          p_member_id: string
          p_model_version: string
          p_user_id: string
        }
        Returns: Json
      }
      save_trade_estimate_reanalysis: {
        Args: {
          p_analysis: Json
          p_inputs: Json
          p_run?: string
          p_trade_id: string
        }
        Returns: string
      }
      search_players: {
        Args: {
          p_exclude_player_ids?: string[]
          p_excluded_teams?: string[]
          p_health?: string
          p_include_player_ids?: string[]
          p_league_id?: string
          p_limit?: number
          p_offset?: number
          p_playing_teams?: string[]
          p_position?: string
          p_query?: string
          p_rookies_only?: boolean
          p_season_year?: number
          p_sort_by?: string
          p_sort_dir?: string
          p_teams?: string[]
        }
        Returns: {
          age: number
          avg_assists: number
          avg_blocks: number
          avg_fantasy_points: number
          avg_minutes_played: number
          avg_points: number
          avg_rebounds: number
          avg_steals: number
          avg_three_pointers_made: number
          avg_turnovers: number
          birthdate: string
          career_regular_season_games: number
          display_name: string
          eligible_positions: string[]
          games_played: number
          headshot_url: string
          id: string
          injury_expected_return: string
          injury_reason: string
          injury_status: string
          nba_id: string
          nba_team: string
          position: string
          projection_assists: number
          projection_blocks: number
          projection_date: string
          projection_fantasy_points: number
          projection_fetched_at: string
          projection_minutes: number
          projection_opponent: string
          projection_points: number
          projection_rebounds: number
          projection_source: string
          projection_source_label: string
          projection_status: string
          projection_steals: number
          projection_three_pointers_made: number
          projection_turnovers: number
          projection_view: string
          stats_season_year: number
          status: string
          years_exp: number
        }[]
      }
      set_lineup_player_pin: {
        Args: {
          p_date: string
          p_league_id: string
          p_pin?: string | null
          p_player_id: string
        }
        Returns: Json
      }
      set_player_slot_atomic: {
        Args: {
          p_game_date: string
          p_league_id: string
          p_league_season_id: string
          p_member_id: string
          p_player_id: string
          p_slot_type: Database["public"]["Enums"]["roster_slot_type"]
          p_week_number: number
        }
        Returns: undefined
      }
      set_player_slot_moves_atomic: {
        Args: {
          p_game_date: string
          p_league_id: string
          p_league_season_id: string
          p_member_id: string
          p_moves: Json
          p_week_number: number
        }
        Returns: undefined
      }
      set_player_slot_moves_atomic_unchecked: {
        Args: {
          p_game_date: string
          p_league_id: string
          p_league_season_id: string
          p_member_id: string
          p_moves: Json
          p_week_number: number
        }
        Returns: undefined
      }
      set_trade_roster_plan_atomic: {
        Args: {
          p_drop_player_ids: string[]
          p_ir_player_ids: string[]
          p_member_id: string
          p_roster_moves?: Json
          p_taxi_player_ids: string[]
          p_trade_id: string
          p_user_id: string
        }
        Returns: undefined
      }
      set_trade_taxi_destinations_atomic: {
        Args: {
          p_member_id: string
          p_player_ids: string[]
          p_trade_id: string
          p_user_id: string
        }
        Returns: undefined
      }
      set_worker_paused: {
        Args: { p_paused: boolean; p_reason?: string }
        Returns: Json
      }
      settle_latest_waiver_runs: {
        Args: { p_drain_started_at: string }
        Returns: number
      }
      settle_waiver_runs: {
        Args: { p_date: string; p_drain_started_at: string; p_timezone: string }
        Returns: number
      }
      start_auction_draft_atomic: {
        Args: {
          p_budget_per_team?: number
          p_is_mock?: boolean
          p_league_id: string
          p_nomination_order_mode?: string
          p_pick_timer_seconds?: number
          p_timer_expiry_behavior?: string
        }
        Returns: {
          budget_per_team: number | null
          completed_at: string | null
          created_at: string
          created_by_member_id: string | null
          current_nomination_order: number
          draft_type: Database["public"]["Enums"]["draft_type"]
          id: string
          is_mock: boolean
          league_id: string
          league_season_id: string
          nomination_order_mode: string
          order_seed: string
          pause_reason: string | null
          paused_at: string | null
          pick_timer_seconds: number
          rookie_draft_order: string
          room_name: string | null
          rounds: number | null
          scheduled_at: string | null
          started_at: string | null
          status: Database["public"]["Enums"]["draft_status"]
          timer_expiry_behavior: string
          timer_paused_remaining_seconds: number | null
        }
        SetofOptions: {
          from: "*"
          to: "drafts"
          isOneToOne: true
          isSetofReturn: false
        }
      }
      start_edge_invocation: {
        Args: { p_function_name: string; p_invocation_key: string }
        Returns: string
      }
      start_mock_draft_room_atomic: {
        Args: { p_draft_id: string; p_member_id: string; p_user_id: string }
        Returns: {
          budget_per_team: number | null
          completed_at: string | null
          created_at: string
          created_by_member_id: string | null
          current_nomination_order: number
          draft_type: Database["public"]["Enums"]["draft_type"]
          id: string
          is_mock: boolean
          league_id: string
          league_season_id: string
          nomination_order_mode: string
          order_seed: string
          pause_reason: string | null
          paused_at: string | null
          pick_timer_seconds: number
          rookie_draft_order: string
          room_name: string | null
          rounds: number | null
          scheduled_at: string | null
          started_at: string | null
          status: Database["public"]["Enums"]["draft_status"]
          timer_expiry_behavior: string
          timer_paused_remaining_seconds: number | null
        }
        SetofOptions: {
          from: "*"
          to: "drafts"
          isOneToOne: true
          isSetofReturn: false
        }
      }
      start_rookie_draft_atomic: {
        Args: {
          p_is_mock?: boolean
          p_league_id: string
          p_pick_timer_seconds?: number
          p_rounds?: number
          p_timer_expiry_behavior?: string
        }
        Returns: Json
      }
      start_work_invocation: {
        Args: { p_function_name: string; p_invocation_key: string }
        Returns: string
      }
      stats_window: { Args: { p_days: number }; Returns: Json }
      stop_draft_atomic: {
        Args: { p_actor_user_id?: string; p_draft_id: string }
        Returns: undefined
      }
      submit_trade_offer_atomic: {
        Args: {
          p_action: string
          p_member_id: string
          p_payload: Json
          p_request_id: string
          p_user_id: string
        }
        Returns: string
      }
      toggle_ir_atomic: {
        Args: {
          p_roster_player_id: string
          p_to_ir: boolean
          p_user_id: string
        }
        Returns: undefined
      }
      toggle_taxi_atomic: {
        Args: {
          p_roster_player_id: string
          p_to_taxi: boolean
          p_user_id: string
        }
        Returns: undefined
      }
      trade_roster_hold_check: {
        Args: {
          p_add_player_id?: string
          p_drop_player_ids?: string[]
          p_member_id: string
          p_to_ir?: boolean
          p_to_taxi?: boolean
          p_user_id: string
        }
        Returns: Json
      }
      trade_value_review_overrides: {
        Args: never
        Returns: {
          resolved_player_id: string
          source_id: string
        }[]
      }
      try_live_poll_lease: {
        Args: { p_lock_key: number; p_ttl_seconds?: number }
        Returns: string
      }
      update_league_configuration_atomic: {
        Args: { p_league_id: string; p_settings: Json; p_slots?: Json }
        Returns: undefined
      }
      update_league_settings_atomic: {
        Args: { p_league_id: string; p_settings: Json }
        Returns: undefined
      }
      update_lineup_slots_atomic: {
        Args: { p_league_id: string; p_slots: Json }
        Returns: undefined
      }
      update_lineup_slots_atomic_unchecked: {
        Args: { p_league_id: string; p_slots: Json }
        Returns: undefined
      }
      update_score_points_atomic: {
        Args: {
          p_league_id: string
          p_league_season_id: string
          p_matchups: Json
          p_week_number: number
        }
        Returns: number
      }
      veto_trade_atomic: {
        Args: { p_member_id: string; p_trade_id: string }
        Returns: Json
      }
      view_activity: {
        Args: { p_league_id: string; p_member_id: string; p_params?: Json }
        Returns: Json
      }
      view_claim_editor: {
        Args: { p_league_id: string; p_member_id: string; p_params?: Json }
        Returns: Json
      }
      view_claims: {
        Args: { p_league_id: string; p_member_id: string; p_params?: Json }
        Returns: Json
      }
      view_context: {
        Args: { p_league_id: string; p_member_id: string; p_params?: Json }
        Returns: Json
      }
      view_draft_room: {
        Args: { p_league_id: string; p_member_id: string; p_params?: Json }
        Returns: Json
      }
      view_draft_rooms: {
        Args: { p_league_id: string; p_member_id: string; p_params?: Json }
        Returns: Json
      }
      view_game_day: {
        Args: { p_league_id: string; p_member_id: string; p_params?: Json }
        Returns: Json
      }
      view_home: {
        Args: { p_league_id: string; p_member_id: string; p_params?: Json }
        Returns: Json
      }
      view_league: {
        Args: { p_league_id: string; p_member_id: string; p_params?: Json }
        Returns: Json
      }
      view_league_history: {
        Args: { p_league_id: string; p_member_id: string; p_params?: Json }
        Returns: Json
      }
      view_league_schedule: {
        Args: { p_league_id: string; p_member_id: string; p_params?: Json }
        Returns: Json
      }
      view_league_settings: {
        Args: { p_league_id: string; p_member_id: string; p_params?: Json }
        Returns: Json
      }
      view_lineup: {
        Args: { p_league_id: string; p_member_id: string; p_params?: Json }
        Returns: Json
      }
      view_picks: {
        Args: { p_league_id: string; p_member_id: string; p_params?: Json }
        Returns: Json
      }
      view_player: {
        Args: { p_league_id: string; p_member_id: string; p_params?: Json }
        Returns: Json
      }
      view_player_search: {
        Args: {
          p_exclude_player_ids?: string[]
          p_excluded_teams?: string[]
          p_health?: string
          p_include_player_ids?: string[]
          p_league_id?: string
          p_limit?: number
          p_offset?: number
          p_playing_teams?: string[]
          p_position?: string
          p_query?: string
          p_rookies_only?: boolean
          p_season_year?: number
          p_sort_by?: string
          p_sort_dir?: string
          p_stats_days?: number
          p_teams?: string[]
        }
        Returns: {
          age: number
          avg_assists: number
          avg_blocks: number
          avg_fantasy_points: number
          avg_minutes_played: number
          avg_points: number
          avg_rebounds: number
          avg_steals: number
          avg_three_pointers_made: number
          avg_turnovers: number
          birthdate: string
          career_regular_season_games: number
          display_name: string
          eligible_positions: string[]
          games_played: number
          headshot_url: string
          id: string
          injury_expected_return: string
          injury_reason: string
          injury_status: string
          nba_id: string
          nba_team: string
          position: string
          projection_assists: number
          projection_blocks: number
          projection_date: string
          projection_fantasy_points: number
          projection_fetched_at: string
          projection_minutes: number
          projection_opponent: string
          projection_points: number
          projection_rebounds: number
          projection_source: string
          projection_source_label: string
          projection_status: string
          projection_steals: number
          projection_three_pointers_made: number
          projection_turnovers: number
          projection_view: string
          stats_season_year: number
          status: string
          years_exp: number
        }[]
      }
      view_players: {
        Args: { p_league_id: string; p_member_id: string; p_params?: Json }
        Returns: Json
      }
      view_profile: {
        Args: { p_league_id: string; p_member_id: string; p_params?: Json }
        Returns: Json
      }
      view_refresh_work: {
        Args: { p_league_id?: string; p_member_id?: string; p_params?: Json }
        Returns: Json
      }
      view_roster: {
        Args: { p_league_id: string; p_member_id: string; p_params?: Json }
        Returns: Json
      }
      view_settings: {
        Args: { p_league_id: string; p_member_id: string; p_params?: Json }
        Returns: Json
      }
      view_standings: {
        Args: { p_league_id: string; p_member_id: string; p_params?: Json }
        Returns: Json
      }
      view_team_timeline: {
        Args: {
          p_before?: Json
          p_league_id: string
          p_limit?: number
          p_member_id: string
        }
        Returns: Json
      }
      view_trade_analysis: {
        Args: { p_league_id: string; p_member_id: string; p_params?: Json }
        Returns: Json
      }
      view_trade_block: {
        Args: { p_league_id: string; p_member_id: string; p_params?: Json }
        Returns: Json
      }
      view_trade_details: {
        Args: { p_league_id: string; p_member_id: string; p_params?: Json }
        Returns: Json
      }
      view_trade_preview: {
        Args: { p_league_id: string; p_member_id: string; p_params?: Json }
        Returns: Json
      }
      view_trades: {
        Args: { p_league_id: string; p_member_id: string; p_params?: Json }
        Returns: Json
      }
      view_transaction_state: {
        Args: { p_league_id: string; p_member_id: string; p_params?: Json }
        Returns: Json
      }
      withdraw_auction_nomination_atomic: {
        Args: {
          p_member_id: string
          p_nomination_id: string
          p_user_id: string
        }
        Returns: boolean
      }
      withdraw_trade_atomic: {
        Args: { p_member_id: string; p_trade_id: string; p_user_id: string }
        Returns: Json
      }
      work_dashboard: {
        Args: never
        Returns: {
          dead: number
          due: number
          failed: number
          kind: string
          running: number
        }[]
      }
    }
    Enums: {
      activity_visibility: "league" | "parties"
      draft_status:
        | "pending"
        | "in_progress"
        | "paused"
        | "completed"
        | "cancelled"
      draft_type: "auction" | "snake"
      league_member_role: "commissioner" | "co_commissioner" | "manager"
      league_status:
        | "setup"
        | "drafting"
        | "active"
        | "playoffs"
        | "offseason"
        | "archived"
      matchup_type:
        | "regular_season"
        | "playoff_quarterfinal"
        | "playoff_semifinal"
        | "playoff_final"
      nba_position: "PG" | "SG" | "SF" | "PF" | "C" | "G" | "F"
      nomination_status: "open" | "sold" | "no_bid" | "withdrawn"
      roster_slot_type:
        | "PG"
        | "SG"
        | "SF"
        | "PF"
        | "C"
        | "G"
        | "F"
        | "UTIL"
        | "BE"
        | "IR"
      trade_side: "proposer" | "recipient"
      trade_status:
        | "pending"
        | "accepted"
        | "rejected"
        | "withdrawn"
        | "vetoed"
        | "completed"
        | "expired"
        | "countered"
        | "edited"
      veto_type: "commissioner" | "member"
      waiver_claim_status:
        | "pending"
        | "succeeded"
        | "failed_priority"
        | "failed_roster"
        | "cancelled"
    }
    CompositeTypes: {
      [_ in never]: never
    }
  }
}

type DatabaseWithoutInternals = Omit<Database, "__InternalSupabase">

type DefaultSchema = DatabaseWithoutInternals[Extract<keyof Database, "public">]

export type Tables<
  DefaultSchemaTableNameOrOptions extends
    | keyof (DefaultSchema["Tables"] & DefaultSchema["Views"])
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
        DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])
    : never = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
      DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])[TableName] extends {
      Row: infer R
    }
    ? R
    : never
  : DefaultSchemaTableNameOrOptions extends keyof (DefaultSchema["Tables"] &
        DefaultSchema["Views"])
    ? (DefaultSchema["Tables"] &
        DefaultSchema["Views"])[DefaultSchemaTableNameOrOptions] extends {
        Row: infer R
      }
      ? R
      : never
    : never

export type TablesInsert<
  DefaultSchemaTableNameOrOptions extends
    | keyof DefaultSchema["Tables"]
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"][TableName] extends {
      Insert: infer I
    }
    ? I
    : never
  : DefaultSchemaTableNameOrOptions extends keyof DefaultSchema["Tables"]
    ? DefaultSchema["Tables"][DefaultSchemaTableNameOrOptions] extends {
        Insert: infer I
      }
      ? I
      : never
    : never

export type TablesUpdate<
  DefaultSchemaTableNameOrOptions extends
    | keyof DefaultSchema["Tables"]
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"][TableName] extends {
      Update: infer U
    }
    ? U
    : never
  : DefaultSchemaTableNameOrOptions extends keyof DefaultSchema["Tables"]
    ? DefaultSchema["Tables"][DefaultSchemaTableNameOrOptions] extends {
        Update: infer U
      }
      ? U
      : never
    : never

export type Enums<
  DefaultSchemaEnumNameOrOptions extends
    | keyof DefaultSchema["Enums"]
    | { schema: keyof DatabaseWithoutInternals },
  EnumName extends DefaultSchemaEnumNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"]
    : never = never,
> = DefaultSchemaEnumNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"][EnumName]
  : DefaultSchemaEnumNameOrOptions extends keyof DefaultSchema["Enums"]
    ? DefaultSchema["Enums"][DefaultSchemaEnumNameOrOptions]
    : never

export type CompositeTypes<
  PublicCompositeTypeNameOrOptions extends
    | keyof DefaultSchema["CompositeTypes"]
    | { schema: keyof DatabaseWithoutInternals },
  CompositeTypeName extends PublicCompositeTypeNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"]
    : never = never,
> = PublicCompositeTypeNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"][CompositeTypeName]
  : PublicCompositeTypeNameOrOptions extends keyof DefaultSchema["CompositeTypes"]
    ? DefaultSchema["CompositeTypes"][PublicCompositeTypeNameOrOptions]
    : never

export const Constants = {
  graphql_public: {
    Enums: {},
  },
  public: {
    Enums: {
      activity_visibility: ["league", "parties"],
      draft_status: [
        "pending",
        "in_progress",
        "paused",
        "completed",
        "cancelled",
      ],
      draft_type: ["auction", "snake"],
      league_member_role: ["commissioner", "co_commissioner", "manager"],
      league_status: [
        "setup",
        "drafting",
        "active",
        "playoffs",
        "offseason",
        "archived",
      ],
      matchup_type: [
        "regular_season",
        "playoff_quarterfinal",
        "playoff_semifinal",
        "playoff_final",
      ],
      nba_position: ["PG", "SG", "SF", "PF", "C", "G", "F"],
      nomination_status: ["open", "sold", "no_bid", "withdrawn"],
      roster_slot_type: [
        "PG",
        "SG",
        "SF",
        "PF",
        "C",
        "G",
        "F",
        "UTIL",
        "BE",
        "IR",
      ],
      trade_side: ["proposer", "recipient"],
      trade_status: [
        "pending",
        "accepted",
        "rejected",
        "withdrawn",
        "vetoed",
        "completed",
        "expired",
        "countered",
        "edited",
      ],
      veto_type: ["commissioner", "member"],
      waiver_claim_status: [
        "pending",
        "succeeded",
        "failed_priority",
        "failed_roster",
        "cancelled",
      ],
    },
  },
} as const

export type LeagueStatus = Database["public"]["Enums"]["league_status"]
export type LeagueMemberRole = Database["public"]["Enums"]["league_member_role"]
export type DraftType = Database["public"]["Enums"]["draft_type"]
export type DraftStatus = Database["public"]["Enums"]["draft_status"]
export type NominationStatus = Database["public"]["Enums"]["nomination_status"]
export type RosterSlotType = Database["public"]["Enums"]["roster_slot_type"]
export type NBAPosition = Database["public"]["Enums"]["nba_position"]
export type WaiverClaimStatus = Database["public"]["Enums"]["waiver_claim_status"]
export type TradeStatus = Database["public"]["Enums"]["trade_status"]
export type TradeSide = Database["public"]["Enums"]["trade_side"]
export type VetoType = Database["public"]["Enums"]["veto_type"]
export type MatchupType = Database["public"]["Enums"]["matchup_type"]

export type Profile = Database["public"]["Tables"]["profiles"]["Row"]
export type League = Database["public"]["Tables"]["leagues"]["Row"]
export type LeagueMember = Database["public"]["Tables"]["league_members"]["Row"]
export type LeagueSeason = Database["public"]["Tables"]["league_seasons"]["Row"]
export type Player = Database["public"]["Tables"]["players"]["Row"]
export type RosterPlayer = Database["public"]["Tables"]["roster_players"]["Row"]
export type WeeklyLineup = Database["public"]["Tables"]["weekly_lineups"]["Row"]
export type PlayerGameStats = Database["public"]["Tables"]["player_game_stats"]["Row"]
export type Matchup = Database["public"]["Tables"]["matchups"]["Row"]
export type Draft = Database["public"]["Tables"]["drafts"]["Row"]
export type DraftPick = Database["public"]["Tables"]["draft_picks"]["Row"]
