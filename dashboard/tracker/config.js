/*
  Customer tracker settings. The only file to edit for shop details.

  supabaseKey is the project's public "anon" key (the same one dashboard/app.js
  uses). It is meant to be public: every lookup goes through the curated
  get_*_public functions, which check the code and the phone digits.
*/
window.NEO_TRACKER_CONFIG = {
  supabaseUrl: 'https://ggsxkhenzdhaachubrsc.supabase.co',
  supabaseKey: 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6Imdnc3hraGVuemRoYWFjaHVicnNjIiwicm9sZSI6ImFub24iLCJpYXQiOjE3ODE3MTEwNjEsImV4cCI6MjA5NzI4NzA2MX0.bDhUK-qJSgcBEcNdEdOaZGg5vsUF6jH2gbSRQaMhjBo',

  shop: {
    name: 'Neo Tokyo Kochi',
    // TODO(owner): the shop's WhatsApp number, digits only with the country
    // code (e.g. '9198470XXXXX'). Empty: the WhatsApp buttons open WhatsApp's
    // own contact picker with the message filled in.
    whatsapp: '',
    // TODO(owner): the number customers should call, as people write it
    // (e.g. '+91 98470 XXXXX'). Empty: the Call buttons are hidden.
    phone: '',
    // Opening hours, shown on the page, in the menu and in the footer.
    hours: 'Mon to Sat, 9:30 am to 7 pm',
    mapsUrl: 'https://www.google.com/maps/search/?api=1&query=Neo+Tokyo+Kochi'
  },

  // "Plan a new PC" on the landing page: the choices customers tap. They go
  // into the WhatsApp message word for word, so write them the way sales
  // would like to read them.
  enquiry: {
    uses: ['Gaming', 'Editing and 3D', 'Streaming', 'Office and study', 'AI and coding'],
    when: ['This week', 'This month', 'Just looking']
  },

  // How often an open result asks the server again (the page also refreshes
  // when the customer comes back to the tab).
  pollMs: 30000
};
