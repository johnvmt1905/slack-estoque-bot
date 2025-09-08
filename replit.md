# Overview

This is a Slack bot application for inventory management (estoque management in Portuguese). The bot integrates with Slack to handle inventory operations through interactive commands and likely connects to Google Apps Script for backend processing. The application appears to be designed for Brazilian users, handling inventory entries with product codes, quantities, and descriptions.

# User Preferences

Preferred communication style: Simple, everyday language.

# System Architecture

## Core Framework
- **Slack Bot Framework**: Built using Slack's Bolt framework (@slack/bolt) for handling Slack events, slash commands, and interactive components
- **Node.js Runtime**: Uses ES modules (type: "module") with modern JavaScript features
- **Environment Configuration**: Leverages dotenv for environment variable management

## Communication Architecture
- **Slack Integration**: Primary interface through Slack workspace integration
- **Channel Resolution**: Intelligent channel targeting system that can use configured channels, private metadata, or direct messages
- **User Identity**: Integrates with Slack's user profile system for display names and user information

## Data Processing
- **Item Parsing**: Implements a structured format for inventory items using "COD;QTD;OBS" (Code;Quantity;Observations) semicolon-separated format
- **Code Normalization**: Applies Unicode normalization (NFKC) and uppercase transformation to product codes for consistency
- **Input Validation**: Includes error handling for malformed inventory item entries

## External Service Integration
- **Google Apps Script Backend**: Connects to a Google Apps Script web application for inventory data processing
- **Shared Secret Authentication**: Uses shared secret mechanism for secure communication with the backend service

## Time Management
- **Date Handling**: Integrates dayjs library for date/time operations, likely for timestamping inventory transactions

## Error Handling and Resilience
- **Input Sanitization**: Robust parsing with error collection for invalid inventory entries
- **Channel Fallback**: Multiple fallback mechanisms for message delivery (configured channel → metadata channel → direct message)

# External Dependencies

## Core Slack Integration
- **@slack/bolt**: Main Slack application framework for event handling and API interactions
- **Slack Web API**: For programmatic Slack workspace interactions

## Backend Services
- **Google Apps Script**: Backend webhook service for inventory data persistence and processing
- **REST API Integration**: HTTP-based communication with external inventory management system

## Utility Libraries
- **dayjs**: Lightweight date/time manipulation library
- **dotenv**: Environment variable configuration management
- **googleapis**: Google API client library for potential extended Google Workspace integration

## Authentication & Security
- **Shared Secret**: Custom authentication mechanism between Slack bot and Google Apps Script backend
- **Environment Variables**: Secure configuration management for API keys, tokens, and service URLs