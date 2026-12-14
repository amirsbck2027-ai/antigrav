//! Drift core: agents, chats, brain, usage, team, GitHub, phone link. No UI here.
pub mod abilities;
pub mod api;
pub mod brain;
pub mod config;
pub mod efforts;
pub mod github;
pub mod hub;
pub mod links;
pub mod model;
pub mod planlimits;
pub mod providers;
pub mod relay;
pub mod remote;
pub mod secret;
pub mod shells;
pub mod skills;
pub mod smart;
pub mod stats;
pub mod team;
pub mod usage;
pub mod update;
pub mod util;
pub mod webpush;
pub mod memory;
pub mod native;

pub fn version() -> &'static str {
    env!("CARGO_PKG_VERSION")
}
