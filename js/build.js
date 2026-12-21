var verificationInstances = [];

Fliplet.Widget.instance('email-verification', function(data) {
  var $container = $(this);
  var widgetId = data.id;
  var verificationReady;
  var verificationPromise = new Promise(function(resolve) {
    verificationReady = resolve;
  });

  verificationInstances.push(verificationPromise);

  var type = 'email';
  var dataSourceId = _.hasIn(data, 'validation.dataSourceQuery.dataSourceId')
    ? data.validation.dataSourceQuery.dataSourceId
    : null;
  var columns = _.hasIn(data, 'validation.dataSourceQuery.columns')
    ? data.validation.dataSourceQuery.columns
    : null;

  // Do not track login related redirects
  if (typeof data.action !== 'undefined') {
    data.action.track = false;
  }

  function init() {
    function validateEmail(email) {
      var re = /^(([^<>()\[\]\\.,;:\s@"]+(\.[^<>()\[\]\\.,;:\s@"]+)*)|(".+"))@((\[[0-9]{1,3}\.[0-9]{1,3}\.[0-9]{1,3}\.[0-9]{1,3}])|(([a-zA-Z\-0-9]+\.)+[a-zA-Z]{2,}))$/;

      return re.test(email);
    }

    function calculateElHeight(el) {
      // Short guard: if hidden or height is 0 (e.g. inside collapsed accordion), re-run once the accordion is shown
      if (!el || !el.length) {
        return;
      }

      var elementHeight = el.outerHeight(true);

      if (!el.is(':visible') || !elementHeight) {
        // Recalculate once the containing accordion pane is shown.
        // Use .on and unbind only when the matching panel opens to support multiple instances.
        var eventNamespace = 'shown.bs.collapse.emailVerification-' + widgetId;
        var handler = function(e) {
          var $root = $('[data-email-verification-id="' + vmData.widgetId + '"]');

          if ($(e.target).has($root).length || $root.has(e.target).length || $(e.target).is($root)) {
            $(document).off(eventNamespace, handler);
            calculateElHeight(el);
          }
        };

        $(document).on(eventNamespace, handler);

        return;
      }


      var parentUUID = el.parent().attr('data-email-verification-uuid');

      if (el.hasClass('start')) {
        $('[data-email-verification-uuid="' + parentUUID + '"]').children('.state.start');

        if (vmData.storedEmail) {
          $('[data-email-verification-uuid="' + parentUUID + '"]').children('.state.start').addClass('has-code');
        }

        setTimeout(function() {
          $('[data-email-verification-uuid="' + parentUUID + '"]').children('.state.start').removeClass('start').addClass('present');
        }, 1000);
      }

      el.parents('.content-wrapper').css('height', elementHeight);
      el.css('overflow', 'auto');
    }

    // Goes up each time the person opens or leaves the code screen, so a
    // resend or code check answered after that is ignored
    var codeScreenVisit = 0;

    var vmData = {
      loading: true,
      auth: false,
      verifyCode: false,
      confirmation: false,
      email: null,
      emailError: false,
      emailErrorMessage: '',
      code: null,
      codeError: false,
      codeErrorMessage: '',
      storedEmail: '',
      resentCode: false,
      resending: false,
      sendValidationLabel: T('widgets.login.emailVerification.email.actions.send'),
      widgetId: widgetId,
      disableButton: false,
      type: type,
      deviceOffline: false,
      securityError: undefined
    };

    var app = new Vue({
      i18n: Fliplet.Locale.plugins.vue(),
      el: $container[0],
      data: vmData,
      methods: {
        redirect: function() {
          // Redirect
          if (data.action) {
            // The time out is to prevent weird transitions between screens on mobile
            setTimeout(function() {
              Fliplet.Navigate.to(data.action);
            }, 1000);
          }
        },
        createUserProfile: function(entry) {
          entry = entry || {};

          if (!entry.dataSourceId || !entry.id) {
            return;
          }

          return {
            type: 'dataSource',
            dataSourceId: entry.dataSourceId,
            dataSourceEntryId: entry.id
          };
        },
        sendValidation: function() {
          this.sendValidationLabel = T('widgets.login.emailVerification.email.progress');
          this.disableButton = true;

          if (!validateEmail(this.email)) {
            this.emailError = true;
            this.emailErrorMessage = T('widgets.login.emailVerification.errors.emailInvalid');
            this.sendValidationLabel = T('widgets.login.emailVerification.email.actions.send');
            this.disableButton = false;

            return Promise.reject(this.emailErrorMessage);
          }

          Fliplet.Analytics.trackEvent({
            category: 'email_verification',
            action: 'code_request'
          });

          return Fliplet.DataSources.connect(dataSourceId, {
            offline: false
          })
            .then(function(dataSource) {
              var where = {};

              where[columns[type + 'Match']] = vmData.email;

              return dataSource.sendValidation({
                type: type,
                where: where,
                codeFormat: 'alphanumeric'
              })
                .then(function() {
                  Fliplet.App.Storage.set('user-email', vmData.email);
                  vmData.storedEmail = vmData.email;
                  app.showVerify();
                  vmData.sendValidationLabel = T('widgets.login.emailVerification.email.actions.send');
                  vmData.disableButton = false;
                })
                .catch(function(err) {
                  vmData.emailErrorMessage = Fliplet.parseError(err) || T('widgets.login.emailVerification.errors.emailVerificationFailed');
                  vmData.emailError = true;
                  vmData.sendValidationLabel = T('widgets.login.emailVerification.email.actions.send');
                  vmData.disableButton = false;

                  return Promise.reject(vmData.emailErrorMessage);
                });
            });
        },
        validate: function() {
          var visit = codeScreenVisit;
          // As they are now: after Back the person can type another address
          var email = vmData.email;
          var code = vmData.code;

          Fliplet.Analytics.trackEvent({
            category: 'email_verification',
            action: 'code_verify'
          });

          Fliplet.DataSources.connect(dataSourceId, {
            offline: false
          })
            .then(function(dataSource) {
              var where = {
                code: code
              };

              where[columns[type + 'Match']] = email;

              Fliplet.Session.get()
                .then(function() {
                  dataSource.validate({
                    type: type,
                    where: where
                  })
                    .then(function(entry) {
                      var user = app.createUserProfile(entry);

                      return Promise.all([
                        Fliplet.App.Storage.set({
                          'fl-chat-source-id': entry.dataSourceId,
                          'fl-chat-auth-email': email,
                          'fl-email-verification': entry
                        }),
                        Fliplet.Profile.set({
                          'email': email,
                          'user': user
                        })
                      ]).then(function() {
                        return Fliplet.Hooks.run('onUserVerified', {
                          entry: entry
                        });
                      }).then(function() {
                        // Refresh the cached session so screens that read
                        // Fliplet.Session.get() immediately after the post-validate
                        // navigation see the logged-in state (PS-1990).
                        return Fliplet.User.getCachedSession({ force: true });
                      });
                    })
                    .then(function() {
                      Fliplet.Analytics.trackEvent({
                        category: 'email_verification',
                        action: 'authenticate_pass'
                      });
                      vmData.verifyCode = false;
                      vmData.confirmation = true;
                      codeScreenVisit++;
                      vmData.codeError = false;
                      vmData.resentCode = false;
                    })
                    .catch(function(error) {
                      Fliplet.Analytics.trackEvent({
                        category: 'email_verification',
                        action: 'authenticate_fail'
                      });

                      if (visit !== codeScreenVisit) {
                        return;
                      }

                      vmData.codeError = true;
                      vmData.codeErrorMessage = Fliplet.parseError(error);
                      vmData.resentCode = false;
                    });
                });
            });
        },
        showVerify: function() {
          codeScreenVisit++;
          vmData.auth = false;
          vmData.verifyCode = true;
          vmData.emailError = false;
          this.$refs.verificationCode.select();
        },
        haveCode: function() {
          Fliplet.Analytics.trackEvent({
            category: 'email_verification',
            action: 'request_skip'
          });

          this.showVerify();
        },
        resendCode: function() {
          if (vmData.resending) {
            return;
          }

          Fliplet.Analytics.trackEvent({
            category: 'email_verification',
            action: 'code_resend'
          });

          vmData.resending = true;

          var visit = codeScreenVisit;
          var email = vmData.email;

          Fliplet.DataSources.connect(dataSourceId, {
            offline: false
          })
            .then(function(dataSource) {
              var where = {};

              where[columns[type + 'Match']] = email;

              return dataSource.sendValidation({
                type: type,
                where: where,
                codeFormat: 'alphanumeric'
              });
            })
            .then(function() {
              vmData.resending = false;

              if (visit !== codeScreenVisit) {
                return;
              }

              vmData.codeError = false;
              vmData.resentCode = true;
            })
            .catch(function(error) {
              vmData.resending = false;

              if (visit !== codeScreenVisit) {
                return;
              }

              var message = Fliplet.parseError(error);

              // A proxy error page parses to raw HTML, which is no message to show
              if (!message || /<[a-z!\/][^>]*>/i.test(message)) {
                message = T('widgets.login.emailVerification.errors.emailVerificationFailed');
              }

              // A refused resend (e.g. the resend cooldown) must not look like a new code was sent
              vmData.codeErrorMessage = message;
              vmData.codeError = true;
              vmData.resentCode = false;
            });
        },
        back: function() {
          codeScreenVisit++;
          vmData.code = '';
          vmData.codeError = false;
          vmData.resentCode = false;
          vmData.auth = true;
          vmData.verifyCode = false;
        },
        changeState: function(state) {
          var $vm = this;

          setTimeout(function nextTick() {
            // Wait for keyboard to be dismissed before calculating element height
            calculateElHeight($($vm.$el).find('.state[data-state=' + state + ']'));

            setTimeout(function() {
              $('[data-email-verification-id="' + vmData.widgetId + '"]').animate({
                scrollLeft: 0
              }, 50);
            }, 250);
          }, 0);
        }
      },
      mounted: function() {
        var vm = this;

        // After half a second show auth
        setTimeout(function() {
          var selector = '.fl-email-verification[data-email-verification-id="' + vmData.widgetId + '"]';

          vmData.auth = true;
          calculateElHeight($(selector).find('.state[data-state=auth]'));
          vmData.loading = false;

          verificationReady({
            instance: vm,
            setEmail: function(email) {
              vm.email = email;
            },
            requestCode: function() {
              return vm.sendValidation();
            }
          });
        }, 500);

        // Check if user is already verified
        if (!Fliplet.Env.get('disableSecurity')) {
          Fliplet.User.getCachedSession()
            .then(function(session) {
              if (!session || !session.accounts) {
                return Promise.reject(T('widgets.login.emailVerification.errors.sessionNotFound'));
              }

              var dataSource = session.accounts.dataSource || [];
              var verifiedAccounts = dataSource.filter(function(dataSourceAccount) {
                return dataSourceAccount.dataSourceId === dataSourceId;
              });

              if (!verifiedAccounts.length) {
                return Promise.reject(T('widgets.login.emailVerification.errors.sessionNotFound'));
              }

              // Update stored email address based on retrieved session
              var entry = verifiedAccounts[0];
              var email = entry.data[columns[type + 'Match']];
              var user = app.createUserProfile(entry);

              return Promise.all([
                Fliplet.App.Storage.set({
                  'fl-chat-source-id': entry.dataSourceId,
                  'fl-chat-auth-email': email,
                  'fl-email-verification': entry
                }),
                Fliplet.Profile.set({
                  'email': email,
                  'user': user
                })
              ]);
            })
            .then(function() {
              var navigate = Fliplet.Navigate.to(data.action);

              if (typeof navigate === 'object' && typeof navigate.then === 'function') {
                return navigate;
              }

              return Promise.resolve();
            })
            .catch(function(error) {
              console.warn(error);
            });
        }

        // Check if user was already around...
        Fliplet.App.Storage.get('user-email')
          .then(function(email) {
            if (!email) {
              return;
            }

            vmData.email = email;
            vmData.storedEmail = email;
          });

        // Check if there are errors from SAML2 features
        if (Fliplet.Navigate.query.error) {
          vmData.securityError = Fliplet.Navigate.query.error;
        }

        // Online/ Offline handlers
        Fliplet.Navigator.onOnline(function() {
          vmData.deviceOffline = false;
        });

        Fliplet.Navigator.onOffline(function() {
          vmData.deviceOffline = true;
        });
      },
      watch: {
        auth: function(newVal) {
          if (newVal) {
            app.changeState('auth');
          }
        },
        verifyCode: function(newVal) {
          if (newVal) {
            app.changeState('verify-code');
          }
        },
        confirmation: function(newVal) {
          if (newVal) {
            app.changeState('confirmation');
          }
        },
        emailError: function(newVal) {
          if (newVal && vmData.auth) {
            setTimeout(function() {
              app.changeState('auth');
            }, 0);
          }
        },
        codeError: function(newVal) {
          if (newVal && vmData.verifyCode) {
            setTimeout(function() {
              app.changeState('verify-code');
            }, 0);
          }
        },
        codeErrorMessage: function() {
          if (!vmData.verifyCode) {
            return;
          }

          // The message can change while codeError is already true, so codeError's watcher won't fire
          setTimeout(function() {
            app.changeState('verify-code');
          }, 0);
        },
        resentCode: function(newVal) {
          if (newVal && vmData.verifyCode) {
            setTimeout(function() {
              app.changeState('verify-code');
            }, 0);
          }
        },
        storedEmail: function(newVal) {
          app.$refs.storedEmail.innerHTML = newVal;
        }
      }
    });
  }

  Fliplet().then(function() {
    init();
  });
});

Fliplet.Verification = Fliplet.Verification || {};

Fliplet.Verification.Email = {
  get: function() {
    return Promise.all(verificationInstances).then(function(instances) {
      return _.first(instances);
    });
  }
};
